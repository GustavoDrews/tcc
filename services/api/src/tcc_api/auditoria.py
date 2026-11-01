"""Trilha de auditoria. `detalhes` só aceita as chaves da lista abaixo, com valores simples, então senha, token,
cookie e chave não têm por onde entrar. Sucesso grava na transação da mudança (`adicionar_auditoria`); negação e
falha gravam numa transação própria (`registrar_auditoria`), porque a do pedido é desfeita.
"""

from __future__ import annotations

import hashlib
import uuid
from collections.abc import Mapping
from typing import Any

from fastapi import Request
from sqlalchemy.orm import Session

from tcc_api.modelos import EventoAuditoria, ResultadoAuditoria
from tcc_api.security.requisicao import ip_cliente

CHAVES_DETALHES_PERMITIDAS = frozenset(
    {
        "motivo",
        "perfil",
        "perfil_anterior",
        "perfil_novo",
        "permissao",
        "tipo_operacao",
        "id_operacao",
        "hash_transacao",
        "endereco",
        "id_medidor",
        "id_cobranca",
        "id_sessao",
        "sessoes_revogadas",
        "hash_usuario",
        "metodo",
        "caminho",
    }
)
_MAX_TEXTO = 200


def hash_usuario(nome_usuario: str) -> str:
    return hashlib.sha256(nome_usuario.encode()).hexdigest()[:16]


def limpar_detalhes(detalhes: Mapping[str, Any] | None) -> dict[str, Any]:
    limpos: dict[str, Any] = {}
    for chave, value in (detalhes or {}).items():
        if chave not in CHAVES_DETALHES_PERMITIDAS:
            continue
        if isinstance(value, bool | int) or value is None:
            limpos[chave] = value
        elif isinstance(value, str):
            limpos[chave] = value[:_MAX_TEXTO]
        elif isinstance(value, uuid.UUID):
            limpos[chave] = str(value)
    return limpos


def _evento(
    requisicao: Request | None,
    *,
    tipo_evento: str,
    resultado: ResultadoAuditoria,
    id_usuario_ator: uuid.UUID | None,
    tipo_alvo: str | None,
    id_alvo: str | None,
    detalhes: Mapping[str, Any] | None,
) -> EventoAuditoria:
    ip = user_agent = id_requisicao = None
    if requisicao is not None:
        ip = ip_cliente(requisicao, requisicao.app.state.configuracao.saltos_proxy_confiaveis)
        user_agent = (requisicao.headers.get("user-agent") or "")[:256] or None
        id_requisicao = getattr(requisicao.state, "id_requisicao", None)
    return EventoAuditoria(
        tipo_evento=tipo_evento,
        resultado=resultado,
        id_usuario_ator=id_usuario_ator,
        tipo_alvo=tipo_alvo,
        id_alvo=id_alvo,
        id_requisicao=id_requisicao,
        ip=ip,
        user_agent=user_agent,
        detalhes=limpar_detalhes(detalhes),
    )


def adicionar_auditoria(
    db: Session,
    requisicao: Request | None,
    *,
    tipo_evento: str,
    resultado: ResultadoAuditoria,
    id_usuario_ator: uuid.UUID | None = None,
    tipo_alvo: str | None = None,
    id_alvo: str | None = None,
    detalhes: Mapping[str, Any] | None = None,
) -> None:
    """Registra na transação corrente; quem chama confirma (commit) junto com a mudança."""
    db.add(
        _evento(
            requisicao,
            tipo_evento=tipo_evento,
            resultado=resultado,
            id_usuario_ator=id_usuario_ator,
            tipo_alvo=tipo_alvo,
            id_alvo=id_alvo,
            detalhes=detalhes,
        )
    )


def registrar_auditoria(
    requisicao: Request,
    *,
    tipo_evento: str,
    resultado: ResultadoAuditoria,
    id_usuario_ator: uuid.UUID | None = None,
    tipo_alvo: str | None = None,
    id_alvo: str | None = None,
    detalhes: Mapping[str, Any] | None = None,
) -> None:
    """Registra em transação própria (sobrevive ao desfazer do pedido)."""
    evento = _evento(
        requisicao,
        tipo_evento=tipo_evento,
        resultado=resultado,
        id_usuario_ator=id_usuario_ator,
        tipo_alvo=tipo_alvo,
        id_alvo=id_alvo,
        detalhes=detalhes,
    )
    with requisicao.app.state.fabrica_sessoes() as sessao:
        sessao.add(evento)
        sessao.commit()
