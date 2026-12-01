"""Testes de integração da API FastAPI (TestClient, sem rede externa)."""

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.routers.official_store import settings

client = TestClient(create_app())


def test_health():
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


def test_unit_economics_endpoint():
    r = client.post("/analytics/unit-economics", json={
        "sale_price": 50.0, "supplier_cost": 15.0, "target_margin_pct": 20.0,
    })
    assert r.status_code == 200
    body = r.json()
    assert body["net_profit"] == pytest.approx(14.0)
    assert body["cmv_teto"] == pytest.approx(19.0)
    assert body["commission"] == pytest.approx(7.0)


@pytest.mark.parametrize("margin", [-1, 100])
def test_unit_economics_rejects_invalid_target_margin(margin):
    r = client.post("/analytics/unit-economics", json={
        "sale_price": 50, "target_margin_pct": margin,
    })
    assert r.status_code == 422


def test_unit_economics_reports_unreachable_roas_as_null():
    r = client.post("/analytics/unit-economics", json={
        "sale_price": 50, "supplier_cost": 50,
    })
    assert r.status_code == 200
    assert r.json()["breakeven_roas"] is None


def test_opportunity_score_endpoint():
    r = client.post("/analytics/opportunity-score", json={
        "sold_30_days": 300, "age_days": 45, "sales_last_24h": 15,
        "rating_star": 4.2, "response_rate": 60,
    })
    assert r.status_code == 200
    assert r.json()["score"] > 50


def test_sales_by_date_endpoint():
    r = client.post("/analytics/sales-by-date", json={
        "snapshots": [
            {"snapshot_date": "2026-10-01", "historical_sold": 100, "price": 50},
            {"snapshot_date": "2026-10-02", "historical_sold": 112, "price": 50},
        ]
    })
    assert r.status_code == 200
    out = r.json()
    assert out[1]["sales_on_date"] == 12
    assert out[1]["revenue_on_date"] == 600.0


def test_pain_miner_endpoint():
    r = client.post("/analytics/pain-miner", json={
        "reviews": [
            {"rating_star": 1, "comment": "rasgou na primeira semana"},
            {"rating_star": 5, "comment": "ótimo"},
        ]
    })
    assert r.status_code == 200
    body = r.json()
    assert body["negative_reviews"] == 1
    assert "Qualidade/Material" in body["category_counts"]


def test_ingest_normalizes_prices():
    """Payload no formato search_items → itens com preço ÷100000."""
    r = client.post("/ingest/payload", json={
        "route": "/api/v4/search/search_items",
        "payload": {"items": [
            {"item_basic": {
                "itemid": 123, "shopid": 456, "name": "Produto X",
                "price": 4990000, "price_min": 4990000, "price_max": 5990000,
                "historical_sold": 500, "ctime": 1700000000,
                "item_rating": {"rating_star": 4.6, "rating_count": 200},
            }},
        ]},
    })
    assert r.status_code == 200
    body = r.json()
    assert body["items_normalized"] == 1
    snap = body["snapshots"][0]
    assert snap["itemid"] == 123
    assert snap["price"] == 49.90
    assert snap["historical_sold"] == 500
    assert snap["rating_star"] == 4.6
    # sem Supabase configurado → campo supabase vem None
    assert body["supabase"] is None


@pytest.mark.parametrize(
    "route, price, sold_fields, expected_lifetime",
    [
        ("/api/v4/search/search_items", 49.90, {}, None),
        ("/api/v4/search/search_items", 50, {"historical_sold": 0}, 0),
        ("overlay/normalized-items", 49.90, {"historical_sold": None}, None),
        ("overlay/normalized-items", 150_000, {"historical_sold": None}, None),
    ],
)
def test_ingest_preserves_prices_in_reais_with_no_models(route, price, sold_fields, expected_lifetime):
    r = client.post("/ingest/payload", json={
        "route": route,
        "price_unit": "brl",
        "payload": {"items": [{"itemid": 123, "price": price, "models": None, **sold_fields}]},
    })
    assert r.status_code == 200
    snap = r.json()["snapshots"][0]
    assert snap["models"] is None
    assert snap["price"] == price
    assert snap["historical_sold"] == expected_lifetime


@pytest.mark.parametrize("unit, item_price, model_price", [
    ("shopee_x100000", 1.0, 0.49),
    ("brl", 100_000, 49_000),
])
def test_ingest_uses_declared_unit_for_item_and_model_prices(unit, item_price, model_price):
    r = client.post("/ingest/payload", json={
        "route": "/api/v4/item/get",
        "price_unit": unit,
        "captured_at": 1796121506,
        "payload": {"data": {"item": {
            "itemid": 123, "price": 100_000,
            "models": [{"modelid": 1, "price": 49_000}],
        }}},
    })
    assert r.status_code == 200
    snap = r.json()["snapshots"][0]
    assert snap["price"] == item_price
    assert snap["models"][0]["price"] == model_price


@pytest.mark.parametrize("route, captured_at, model_price, expected_models", [
    ("/api/v4/item/get", 1796121506, 19.95, [{"modelid": 1, "price": 19.95}]),
    ("overlay/normalized-items", 1796121506, 1_995_000, []),
    ("overlay/normalized-items", None, 1_995_000, []),
])
def test_ingest_preserves_legacy_extension_prices_without_declared_unit(
    route, captured_at, model_price, expected_models,
):
    r = client.post("/ingest/payload", json={
        "route": route,
        "captured_at": captured_at,
        "payload": {"items": [{
            "itemid": 123, "price": 49.90,
            "models": [{"modelid": 1, "price": model_price}],
        }]},
    })
    assert r.status_code == 200
    snap = r.json()["snapshots"][0]
    assert snap["price"] == 49.90
    assert snap["models"] == expected_models
    assert snap["historical_sold"] is None


def test_ingest_empty_payload():
    r = client.post("/ingest/payload", json={
        "route": "/api/v4/search/search_items", "payload": {}})
    assert r.status_code == 200
    assert r.json()["items_normalized"] == 0


@pytest.mark.parametrize(
    "route, fields, monthly, lifetime",
    [
        ("/api/v4/search/search_items", {"sold": 30}, 30, None),
        ("/api/v4/search/search_items", {"sold": 30, "sold_30_days": 0}, 0, None),
        ("/api/v4/search/search_items", {"sold": 30, "historical_sold": 0}, 30, 0),
        ("/api/v4/item/get", {"sold": 900}, None, 900),
        ("/api/v4/item/get", {"sold": 30, "historical_sold": 900}, 30, 900),
        ("/api/v4/item/get", {"sold": 900, "historical_sold": 900}, None, 900),
        ("/api/v4/pdp/get_pc?itemid=123",
         {"sold": 900, "sold_30_days": 30}, 30, 900),
    ],
)
def test_ingest_keeps_monthly_and_lifetime_sales_separate(route, fields, monthly, lifetime):
    r = client.post("/ingest/payload", json={
        "route": route,
        "payload": {"data": {"item": {"itemid": 123, **fields}}},
    })
    assert r.status_code == 200
    snap = r.json()["snapshots"][0]
    assert snap["sold_30_days"] == monthly
    assert snap["historical_sold"] == lifetime


def test_official_orders_503_without_credentials():
    r = client.get("/official/orders?time_from=1&time_to=2")
    assert r.status_code == 503


def test_official_partner_credentials_alone_allow_authorization_but_not_shop_calls(monkeypatch):
    monkeypatch.setattr(settings, "shopee_partner_id", 123)
    monkeypatch.setattr(settings, "shopee_partner_key", "offline-placeholder")
    monkeypatch.setattr(settings, "shopee_access_token", "")
    monkeypatch.setattr(settings, "shopee_shop_id", 0)

    assert client.get("/official/orders?time_from=1&time_to=2").status_code == 503
    assert client.get("/official/orders/SN001/escrow").status_code == 503
    assert client.get("/official/auth-url", params={
        "redirect_url": "https://example.test",
    }).status_code == 200
