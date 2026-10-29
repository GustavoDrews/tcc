"""Montagem da aplicação FastAPI. Subir com: `uvicorn tcc_api.main:create_app --factory`."""

from __future__ import annotations

import logging
import re
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime

from fastapi import FastAPI, Request, Response

from tcc_api.chain.abi import load_abi
from tcc_api.chain.client import ChainClient, ChainUnavailable
from tcc_api.chain.keys import load_relayer_account
from tcc_api.chain.relayer import Relayer
from tcc_api.config import Settings, get_settings
from tcc_api.db import create_db_engine, create_session_factory
from tcc_api.errors import register_error_handlers
from tcc_api.logging_config import configure_logging
from tcc_api.routers import audit, auth, bills, chain, governance, health, meters, operations, users, wallets
from tcc_api.security.passwords import PasswordHasher
from tcc_api.security.throttle import LoginThrottle

logger = logging.getLogger("tcc_api.http")
_REQUEST_ID = re.compile(r"^[A-Za-z0-9-]{8,64}$")
# Todos os routers da API; o teste de segurança das rotas percorre esta mesma lista.
ROUTERS = (
    health.router,
    auth.router,
    users.router,
    audit.router,
    meters.router,
    bills.router,
    wallets.router,
    governance.router,
    operations.router,
    chain.router,
)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    engine = create_db_engine(settings.database_url.get_secret_value())
    chain_client = ChainClient(settings, load_abi(settings.abi_path))
    has_key = settings.relayer_private_key is not None or settings.relayer_private_key_file is not None
    relayer = Relayer(load_relayer_account(settings)) if has_key else None

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        # Em teste o pytest controla os logs; configurar a raiz aqui tiraria o `caplog`.
        if settings.environment != "test":
            configure_logging(settings.log_level)
        if relayer is not None:
            try:
                if chain_client.is_owner(relayer.address):
                    raise RuntimeError(
                        "A chave do relayer é a do owner do contrato: use uma conta de operador separada."
                    )
            except ChainUnavailable:
                logger.warning("nó da rede indisponível na subida; a conta do relayer será conferida no /readyz")
        yield
        engine.dispose()

    app = FastAPI(
        title="TCC — API da distribuidora",
        version="0.1.0",
        docs_url="/docs" if settings.docs_enabled else None,
        redoc_url=None,
        openapi_url="/openapi.json" if settings.docs_enabled else None,
        lifespan=lifespan,
    )
    app.state.settings = settings
    app.state.engine = engine
    app.state.session_factory = create_session_factory(engine)
    app.state.clock = lambda: datetime.now(UTC)  # os testes trocam por um relógio controlável
    app.state.hasher = PasswordHasher(
        time_cost=settings.argon2_time_cost,
        memory_kib=settings.argon2_memory_kib,
        parallelism=settings.argon2_parallelism,
    )
    app.state.throttle = LoginThrottle(settings)
    app.state.chain = chain_client
    app.state.relayer = relayer
    app.state.readiness_checks = (health.check_chain,)

    @app.middleware("http")
    async def request_context(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        supplied = request.headers.get("x-request-id", "")
        request.state.request_id = supplied if _REQUEST_ID.match(supplied) else uuid.uuid4().hex
        started = time.perf_counter()
        response = await call_next(request)
        response.headers["X-Request-ID"] = request.state.request_id
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        # Só método, caminho, status e duração: nunca corpo, cabeçalhos nem query string.
        logger.info(
            "%s %s -> %s (%.1f ms) request_id=%s",
            request.method,
            request.url.path,
            response.status_code,
            (time.perf_counter() - started) * 1000,
            request.state.request_id,
        )
        return response

    register_error_handlers(app)
    for router in ROUTERS:
        app.include_router(router)
    return app
