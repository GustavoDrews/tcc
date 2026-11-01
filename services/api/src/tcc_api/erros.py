"""Erros da API num formato único: {"erro": {"code", "message", "idRequisicao", "detalhes"?}}.

Nunca devolve stack trace, valor de campo recebido nem texto de exceção interna.
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger("tcc_api.erros")


class ErroApi(Exception):
    """Erro de negócio com código HTTP e código estável para a interface."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        *,
        detalhes: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.detalhes = detalhes
        self.headers = headers


def corpo_erro(requisicao: Request, code: str, message: str, detalhes: Any = None) -> dict[str, Any]:
    corpo: dict[str, Any] = {
        "codigo": code,
        "mensagem": message,
        "idRequisicao": getattr(requisicao.state, "id_requisicao", None),
    }
    if detalhes is not None:
        corpo["detalhes"] = detalhes
    return {"erro": corpo}


def _nome_do_codigo(status_code: int) -> str:
    return {
        400: "requisicao_invalida",
        401: "nao_autenticado",
        403: "proibido",
        404: "nao_encontrado",
        405: "metodo_nao_permitido",
        409: "conflito",
        413: "payload_grande_demais",
        422: "erro_validacao",
        429: "limite_excedido",
        503: "indisponivel",
    }.get(status_code, "erro_http")


def registrar_tratadores_erro(app: FastAPI) -> None:
    @app.exception_handler(ErroApi)
    async def _erro_api(requisicao: Request, exc: ErroApi) -> JSONResponse:
        return JSONResponse(
            corpo_erro(requisicao, exc.code, exc.message, exc.detalhes),
            status_code=exc.status_code,
            headers=exc.headers,
        )

    @app.exception_handler(RequestValidationError)
    async def _erro_validacao(requisicao: Request, exc: RequestValidationError) -> JSONResponse:
        # Só local e tipo do problema: `input` e `ctx` do pydantic repetiriam o que o cliente enviou (senhas incluídas).
        detalhes = [
            {"loc": [str(part) for part in item["loc"]], "type": item["type"], "msg": item["msg"]}
            for item in exc.errors()
        ]
        return JSONResponse(corpo_erro(requisicao, "erro_validacao", "Dados inválidos.", detalhes), status_code=422)

    @app.exception_handler(StarletteHTTPException)
    async def _erro_http(requisicao: Request, exc: StarletteHTTPException) -> JSONResponse:
        message = "Recurso não encontrado." if exc.status_code == 404 else "Requisição não atendida."
        return JSONResponse(
            corpo_erro(requisicao, _nome_do_codigo(exc.status_code), message),
            status_code=exc.status_code,
            headers=getattr(exc, "headers", None),
        )

    @app.exception_handler(Exception)
    async def _inesperado(requisicao: Request, exc: Exception) -> JSONResponse:
        # O detalhe vai para o log do servidor (sem corpo nem cabeçalhos); a resposta é fixa.
        logger.error(
            "erro inesperado em %s %s: %s", requisicao.method, requisicao.url.path, type(exc).__name__, exc_info=exc
        )
        return JSONResponse(corpo_erro(requisicao, "erro_interno", "Erro interno."), status_code=500)
