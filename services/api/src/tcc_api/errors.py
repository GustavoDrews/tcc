"""Erros da API num formato único: {"error": {"code", "message", "requestId", "details"?}}.

Nunca devolve stack trace, valor de campo recebido nem texto de exceção interna.
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger("tcc_api.errors")


class AppError(Exception):
    """Erro de negócio com código HTTP e código estável para a interface."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        *,
        details: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details
        self.headers = headers


def error_body(request: Request, code: str, message: str, details: Any = None) -> dict[str, Any]:
    body: dict[str, Any] = {
        "code": code,
        "message": message,
        "requestId": getattr(request.state, "request_id", None),
    }
    if details is not None:
        body["details"] = details
    return {"error": body}


def _status_code_name(status_code: int) -> str:
    return {
        400: "bad_request",
        401: "unauthenticated",
        403: "forbidden",
        404: "not_found",
        405: "method_not_allowed",
        409: "conflict",
        413: "payload_too_large",
        422: "validation_error",
        429: "rate_limited",
        503: "unavailable",
    }.get(status_code, "http_error")


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(request: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(
            error_body(request, exc.code, exc.message, exc.details), status_code=exc.status_code, headers=exc.headers
        )

    @app.exception_handler(RequestValidationError)
    async def _validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        # Só local e tipo do problema: `input` e `ctx` do pydantic repetiriam o que o cliente enviou (senhas incluídas).
        details = [
            {"loc": [str(part) for part in item["loc"]], "type": item["type"], "msg": item["msg"]}
            for item in exc.errors()
        ]
        return JSONResponse(error_body(request, "validation_error", "Dados inválidos.", details), status_code=422)

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        message = "Recurso não encontrado." if exc.status_code == 404 else "Requisição não atendida."
        return JSONResponse(
            error_body(request, _status_code_name(exc.status_code), message),
            status_code=exc.status_code,
            headers=getattr(exc, "headers", None),
        )

    @app.exception_handler(Exception)
    async def _unexpected(request: Request, exc: Exception) -> JSONResponse:
        # O detalhe vai para o log do servidor (sem corpo nem cabeçalhos); a resposta é fixa.
        logger.error("erro inesperado em %s %s: %s", request.method, request.url.path, type(exc).__name__, exc_info=exc)
        return JSONResponse(error_body(request, "internal_error", "Erro interno."), status_code=500)
