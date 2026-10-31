"""Montagem da aplicação FastAPI. Subir com: `uvicorn tcc_api.main:criar_app --factory`."""

from __future__ import annotations

import logging
import re
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime

from fastapi import FastAPI, Request, Response

from tcc_api.banco import criar_engine_banco, criar_fabrica_sessoes
from tcc_api.chain.abi import carregar_abi
from tcc_api.chain.chaves import carregar_conta_relayer
from tcc_api.chain.cliente import ChainIndisponivel, ClienteChain
from tcc_api.chain.relayer import Relayer
from tcc_api.config import Configuracao, get_configuracao
from tcc_api.config_log import configurar_logs
from tcc_api.erros import registrar_tratadores_erro
from tcc_api.routers import (
    auditoria,
    autenticacao,
    blockchain,
    carteiras,
    cobrancas,
    governanca,
    medidores,
    operacoes,
    saude,
    usuarios,
)
from tcc_api.security.limite_tentativas import LimiteLogin
from tcc_api.security.senhas import HasherSenha

logger = logging.getLogger("tcc_api.http")
_ID_REQUISICAO = re.compile(r"^[A-Za-z0-9-]{8,64}$")
# Todos os routers da API; o teste de segurança das rotas percorre esta mesma lista.
ROTEADORES = (
    saude.router,
    autenticacao.router,
    usuarios.router,
    auditoria.router,
    medidores.router,
    cobrancas.router,
    carteiras.router,
    governanca.router,
    operacoes.router,
    blockchain.router,
)


def criar_app(configuracao: Configuracao | None = None) -> FastAPI:
    configuracao = configuracao or get_configuracao()
    engine = criar_engine_banco(configuracao.url_banco.get_secret_value())
    cliente_chain = ClienteChain(configuracao, carregar_abi(configuracao.caminho_abi))
    tem_chave = configuracao.chave_privada_relayer is not None or configuracao.chave_privada_relayer_arquivo is not None
    relayer = Relayer(carregar_conta_relayer(configuracao)) if tem_chave else None

    @asynccontextmanager
    async def ciclo_vida(_: FastAPI) -> AsyncIterator[None]:
        # Em teste o pytest controla os logs; configurar a raiz aqui tiraria o `caplog`.
        if configuracao.ambiente != "teste":
            configurar_logs(configuracao.nivel_log)
        if relayer is not None:
            try:
                if cliente_chain.is_owner(relayer.endereco):
                    raise RuntimeError(
                        "A chave do relayer é a do owner do contrato: use uma conta de operador separada."
                    )
            except ChainIndisponivel:
                logger.warning("nó da rede indisponível na subida; a conta do relayer será conferida no /readyz")
        yield
        engine.dispose()

    app = FastAPI(
        title="TCC: API da distribuidora",
        version="0.1.0",
        docs_url="/docs" if configuracao.docs_habilitada else None,
        redoc_url=None,
        openapi_url="/openapi.json" if configuracao.docs_habilitada else None,
        lifespan=ciclo_vida,
    )
    app.state.configuracao = configuracao
    app.state.engine = engine
    app.state.fabrica_sessoes = criar_fabrica_sessoes(engine)
    app.state.relogio = lambda: datetime.now(UTC)  # os testes trocam por um relógio controlável
    app.state.hasher = HasherSenha(
        custo_tempo=configuracao.argon2_custo_tempo,
        memoria_kib=configuracao.argon2_memoria_kib,
        paralelismo=configuracao.argon2_paralelismo,
    )
    app.state.limite_login = LimiteLogin(configuracao)
    app.state.chain = cliente_chain
    app.state.relayer = relayer
    app.state.verificacoes_prontidao = (saude.conferir_chain,)

    @app.middleware("http")
    async def contexto_requisicao(requisicao: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        informado = requisicao.headers.get("x-request-id", "")
        requisicao.state.id_requisicao = informado if _ID_REQUISICAO.match(informado) else uuid.uuid4().hex
        inicio = time.perf_counter()
        resposta = await call_next(requisicao)
        resposta.headers["X-Request-ID"] = requisicao.state.id_requisicao
        resposta.headers["X-Content-Type-Options"] = "nosniff"
        resposta.headers["Referrer-Policy"] = "no-referrer"
        if requisicao.url.path.startswith("/api/"):
            resposta.headers["Cache-Control"] = "no-store"
        # Só método, caminho, status e duração: nunca corpo, cabeçalhos nem query string.
        logger.info(
            "%s %s -> %s (%.1f ms) id_requisicao=%s",
            requisicao.method,
            requisicao.url.path,
            resposta.status_code,
            (time.perf_counter() - inicio) * 1000,
            requisicao.state.id_requisicao,
        )
        return resposta

    registrar_tratadores_erro(app)
    for router in ROTEADORES:
        app.include_router(router)
    return app
