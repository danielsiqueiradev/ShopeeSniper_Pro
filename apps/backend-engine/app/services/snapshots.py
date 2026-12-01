"""Sales-by-date: replica em Python a lógica da view vw_sales_by_date_velocity
(LAG sobre historical_sold) pra uso offline/testes e deltas em tempo real."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any


def _parse_date(v: Any) -> date | None:
    if isinstance(v, date):
        return v
    try:
        return datetime.strptime(str(v)[:10], "%Y-%m-%d").date()
    except (ValueError, TypeError):
        return None


def compute_sales_deltas(snapshots: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Dada uma série de snapshots de um item, devolve vendas/receita por data.

    Cada snapshot precisa de: snapshot_date, historical_sold, price.
    Ordena por data; delta negativo (reset do contador da Shopee) → 0.
    avg_daily_normalized divide o delta pelos dias decorridos (gaps de coleta).
    """
    rows = []
    for s in snapshots:
        d = _parse_date(s.get("snapshot_date"))
        if d is None:
            continue
        price = s.get("price")
        historical_sold = s.get("historical_sold")
        rows.append({
            "snapshot_date": d,
            "price": float(price) if price is not None else None,
            "historical_sold": int(historical_sold) if historical_sold is not None else None,
        })
    rows.sort(key=lambda r: r["snapshot_date"])

    out: list[dict[str, Any]] = []
    prev: dict | None = None
    for r in rows:
        days = (r["snapshot_date"] - prev["snapshot_date"]).days if prev else None
        sales = revenue = avg_norm = None
        sold = r["historical_sold"]
        prev_sold = prev["historical_sold"] if prev else None
        if sold is not None and prev_sold is not None:
            delta = sold - prev_sold
            sales = max(0, delta)
            if delta < 0:
                revenue = 0
            elif r["price"] is not None:
                revenue = round(sales * r["price"], 2)
            avg_norm = round(sales / days, 2) if days and days > 0 else None
        out.append({
            "snapshot_date": r["snapshot_date"].isoformat(),
            "sales_on_date": sales,
            "revenue_on_date": revenue,
            "days_since_prev": days,
            "avg_daily_normalized": avg_norm,
        })
        prev = r
    return out
