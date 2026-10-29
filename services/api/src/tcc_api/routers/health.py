"""Vida e prontidão. Públicas e sem detalhes internos; não passam pelo proxy `/api` dos dApps."""

from __future__ import annotations

import logging

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text

from tcc_api.chain.client import ChainClient, ChainUnavailable
from tcc_api.chain.relayer import Relayer
from tcc_api.schema import EXPECTED_REVISION

logger = logging.getLogger("tcc_api.health")
router = APIRouter(tags=["infra"])


@router.get("/healthz")
def healthz() -> dict[str, str]:
    return {"status": "ok"}


def check_database(request: Request) -> dict[str, str]:
    """Banco acessível, esquema na revisão esperada e papel sem superusuário em produção."""
    checks: dict[str, str] = {}
    try:
        with request.app.state.engine.connect() as connection:
            version = connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one_or_none()
            is_super = connection.execute(
                text("SELECT rolsuper FROM pg_roles WHERE rolname = current_user")
            ).scalar_one()
        checks["database"] = "ok"
        checks["migrations"] = "ok" if version == EXPECTED_REVISION else "outdated"
        checks["database_role"] = "superuser" if (is_super and request.app.state.settings.is_production) else "ok"
    except Exception as error:
        logger.warning("readyz: banco indisponível (%s)", type(error).__name__)
        checks.update(database="unavailable", migrations="unknown", database_role="unknown")
    return checks


def check_chain(request: Request) -> dict[str, str]:
    """Nó acessível, contrato com papel de operador e relayer autorizado (e que não seja o owner)."""
    chain: ChainClient = request.app.state.chain
    relayer: Relayer | None = request.app.state.relayer
    checks: dict[str, str] = {}
    try:
        chain.check_contract_version()
        checks.update(rpc="ok", contract="ok")
    except ChainUnavailable:
        logger.warning("readyz: nó da rede indisponível")
        return {"rpc": "unavailable", "contract": "unknown", "relayer": "unknown"}
    except RuntimeError as error:
        logger.warning("readyz: contrato inválido (%s)", error)
        return {"rpc": "ok", "contract": "invalid", "relayer": "unknown"}
    if relayer is None:
        checks["relayer"] = "not_configured"
        return checks
    try:
        if chain.is_owner(relayer.address):
            checks["relayer"] = "is_owner"
        else:
            checks["relayer"] = "ok" if chain.is_operator(relayer.address) else "not_authorized"
    except ChainUnavailable:
        checks["relayer"] = "unknown"
    return checks


@router.get("/readyz")
def readyz(request: Request) -> JSONResponse:
    checks = check_database(request)
    extra = getattr(request.app.state, "readiness_checks", ())
    for check in extra:
        checks.update(check(request))
    ready = all(value == "ok" for value in checks.values())
    return JSONResponse(
        {"status": "ready" if ready else "unavailable", "checks": checks}, status_code=200 if ready else 503
    )
