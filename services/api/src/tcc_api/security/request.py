"""Dados da requisição que dependem de confiança: IP do cliente, `Origin` exato e cabeçalhos de busca."""

from __future__ import annotations

import ipaddress

from fastapi import Request

from tcc_api.config import Settings
from tcc_api.errors import AppError

UNSAFE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def client_ip(request: Request, trusted_hops: int) -> str | None:
    """IP do cliente. Com `trusted_hops = N`, vale a N-ésima entrada de X-Forwarded-For contada da direita (a que o
    nosso proxy mais próximo anexou); o que o cliente escreveu à esquerda é ignorado. Sem proxy confiável, o socket."""
    peer = request.client.host if request.client else None
    if trusted_hops <= 0:
        return peer
    entries = [item.strip() for item in request.headers.get("x-forwarded-for", "").split(",") if item.strip()]
    if len(entries) < trusted_hops:
        return peer
    candidate = entries[-trusted_hops]
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        return peer


def enforce_origin(request: Request, settings: Settings) -> None:
    """Escritas só aceitam a origem exata dos dApps. Os hosts `client.` e `distributor.` são do mesmo site, então
    `SameSite=Strict` sozinho não impede um pedido vindo do irmão: a origem é conferida, e o `Origin` é obrigatório."""
    if request.method not in UNSAFE_METHODS:
        return
    if request.headers.get("sec-fetch-site", "").lower() in {"cross-site", "same-site"}:
        raise AppError(403, "origin_not_allowed", "Origem não permitida.")
    origin = request.headers.get("origin")
    if origin is None:
        raise AppError(403, "origin_required", "Origem ausente.")
    if origin.rstrip("/") not in settings.origins:
        raise AppError(403, "origin_not_allowed", "Origem não permitida.")
