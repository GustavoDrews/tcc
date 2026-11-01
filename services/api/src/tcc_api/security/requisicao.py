"""Dados da requisição que dependem de confiança: IP do cliente, `Origin` exato e cabeçalhos de busca."""

from __future__ import annotations

import ipaddress

from fastapi import Request

from tcc_api.config import Configuracao
from tcc_api.erros import ErroApi

METODOS_INSEGUROS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def ip_cliente(requisicao: Request, saltos_confiaveis: int) -> str | None:
    """IP do cliente. Com `saltos_confiaveis = N`, vale a N-ésima entrada de X-Forwarded-For contada da direita (a que o
    nosso proxy mais próximo anexou); o que o cliente escreveu à esquerda é ignorado. Sem proxy confiável, o socket."""
    par = requisicao.client.host if requisicao.client else None
    if saltos_confiaveis <= 0:
        return par
    entradas = [item.strip() for item in requisicao.headers.get("x-forwarded-for", "").split(",") if item.strip()]
    if len(entradas) < saltos_confiaveis:
        return par
    candidato = entradas[-saltos_confiaveis]
    try:
        return str(ipaddress.ip_address(candidato))
    except ValueError:
        return par


def exigir_origem(requisicao: Request, configuracao: Configuracao) -> None:
    """Escritas só aceitam a origem exata dos dApps. Os hosts `client.` e `distributor.` são do mesmo site, então
    `SameSite=Strict` sozinho não impede um pedido vindo do irmão: a origem é conferida, e o `Origin` é obrigatório."""
    if requisicao.method not in METODOS_INSEGUROS:
        return
    if requisicao.headers.get("sec-fetch-site", "").lower() in {"cross-site", "same-site"}:
        raise ErroApi(403, "origem_nao_permitida", "Origem não permitida.")
    origem = requisicao.headers.get("origin")
    if origem is None:
        raise ErroApi(403, "origem_obrigatoria", "Origem ausente.")
    if origem.rstrip("/") not in configuracao.origens:
        raise ErroApi(403, "origem_nao_permitida", "Origem não permitida.")
