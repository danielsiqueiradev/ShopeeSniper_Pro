"""ShopeeSniper Pro — Backend Engine (FastAPI)."""

from __future__ import annotations

import hmac
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Security
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import APIKeyHeader

from .config import settings
from .routers import analytics, ingest, official_store


def require_backend_api_key(
    api_key: Annotated[str | None, Security(APIKeyHeader(name="X-API-Key", auto_error=False))],
) -> None:
    expected = settings.backend_api_key
    if not expected:
        raise HTTPException(503, "Chave do backend não configurada")
    if not api_key or not hmac.compare_digest(api_key.encode(), expected.encode()):
        raise HTTPException(401, "Chave do backend ausente ou inválida",
                            headers={"WWW-Authenticate": "APIKey"})


def create_app() -> FastAPI:
    app = FastAPI(
        title="ShopeeSniper Pro — Backend Engine",
        version="1.0.0",
        description=(
            "Inteligência de mercado Shopee: unit economics reverso, "
            "opportunity score, pain miner e integração Open Platform v2."
        ),
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],          # extensão Chrome (chrome-extension://*)
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(ingest.router, dependencies=[Depends(require_backend_api_key)])
    app.include_router(analytics.router)
    app.include_router(official_store.router, dependencies=[Depends(require_backend_api_key)])

    @app.get("/health")
    def health() -> dict:
        return {"status": "ok", "service": "shopee-sniper-pro"}

    return app


app = create_app()
