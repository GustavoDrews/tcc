"""Vida e prontidão. Públicas e sem detalhes internos; não passam pelo proxy `/api` dos dApps."""

from __future__ import annotations

import logging

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text

from tcc_api.chain.cliente import ChainIndisponivel, ClienteChain
from tcc_api.chain.relayer import Relayer
from tcc_api.versao_esquema import REVISAO_ESPERADA

logger = logging.getLogger("tcc_api.saude")
router = APIRouter(tags=["infra"])


@router.get("/healthz")
def healthz() -> dict[str, str]:
    return {"estado": "ok"}


def conferir_banco(requisicao: Request) -> dict[str, str]:
    """Banco acessível, esquema na revisão esperada e papel sem superusuário em produção."""
    verificacoes: dict[str, str] = {}
    try:
        with requisicao.app.state.engine.connect() as conexao:
            versao = conexao.execute(text("SELECT version_num FROM alembic_version")).scalar_one_or_none()
            superusuario = conexao.execute(
                text("SELECT rolsuper FROM pg_roles WHERE rolname = current_user")
            ).scalar_one()
        verificacoes["banco"] = "ok"
        verificacoes["migracoes"] = "ok" if versao == REVISAO_ESPERADA else "desatualizada"
        verificacoes["papel_banco"] = (
            "superusuario" if (superusuario and requisicao.app.state.configuracao.is_producao) else "ok"
        )
    except Exception as erro:
        logger.warning("readyz: banco indisponível (%s)", type(erro).__name__)
        verificacoes.update(banco="indisponivel", migracoes="desconhecido", papel_banco="desconhecido")
    return verificacoes


def conferir_chain(requisicao: Request) -> dict[str, str]:
    """Nó acessível, contrato com papel de operador e relayer autorizado (e que não seja o owner)."""
    chain: ClienteChain = requisicao.app.state.chain
    relayer: Relayer | None = requisicao.app.state.relayer
    verificacoes: dict[str, str] = {}
    try:
        chain.conferir_versao_contrato()
        verificacoes.update(rpc="ok", contrato="ok")
    except ChainIndisponivel:
        logger.warning("readyz: nó da rede indisponível")
        return {"rpc": "indisponivel", "contrato": "desconhecido", "relayer": "desconhecido"}
    except RuntimeError as erro:
        logger.warning("readyz: contrato inválido (%s)", erro)
        return {"rpc": "ok", "contrato": "invalido", "relayer": "desconhecido"}
    if relayer is None:
        verificacoes["relayer"] = "nao_configurado"
        return verificacoes
    try:
        if chain.is_owner(relayer.endereco):
            verificacoes["relayer"] = "e_owner"
        else:
            verificacoes["relayer"] = "ok" if chain.is_operador(relayer.endereco) else "nao_autorizado"
    except ChainIndisponivel:
        verificacoes["relayer"] = "desconhecido"
    return verificacoes


@router.get("/readyz")
def readyz(requisicao: Request) -> JSONResponse:
    verificacoes = conferir_banco(requisicao)
    extras = getattr(requisicao.app.state, "verificacoes_prontidao", ())
    for conferir in extras:
        verificacoes.update(conferir(requisicao))
    pronta = all(valor == "ok" for valor in verificacoes.values())
    return JSONResponse(
        {"estado": "pronta" if pronta else "indisponivel", "verificacoes": verificacoes},
        status_code=200 if pronta else 503,
    )
