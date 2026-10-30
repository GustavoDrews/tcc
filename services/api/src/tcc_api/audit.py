"""Trilha de auditoria. `details` só aceita chaves da lista abaixo, com valores simples: senha, token, cookie e
chaves não têm por onde entrar.

Duas formas de gravar:
- `add_audit`: na MESMA transação da mudança (sucesso), então não existe mudança sem registro;
- `record_audit`: em transação PRÓPRIA (negações e falhas), porque a transação do pedido é desfeita nesses casos.
"""

from __future__ import annotations

import hashlib
import uuid
from collections.abc import Mapping
from typing import Any

from fastapi import Request
from sqlalchemy.orm import Session

from tcc_api.models import AuditEvent, AuditOutcome
from tcc_api.security.request import client_ip

ALLOWED_DETAIL_KEYS = frozenset(
    {
        "reason",
        "role",
        "previous_role",
        "new_role",
        "permission",
        "operation_kind",
        "operation_id",
        "tx_hash",
        "address",
        "meter_id",
        "bill_id",
        "session_id",
        "sessions_revoked",
        "username_hash",
        "method",
        "path",
    }
)
_MAX_TEXT = 200


def username_hash(username: str) -> str:
    return hashlib.sha256(username.encode()).hexdigest()[:16]


def sanitize_details(details: Mapping[str, Any] | None) -> dict[str, Any]:
    clean: dict[str, Any] = {}
    for key, value in (details or {}).items():
        if key not in ALLOWED_DETAIL_KEYS:
            continue
        if isinstance(value, bool | int) or value is None:
            clean[key] = value
        elif isinstance(value, str):
            clean[key] = value[:_MAX_TEXT]
        elif isinstance(value, uuid.UUID):
            clean[key] = str(value)
    return clean


def _event(
    request: Request | None,
    *,
    event_type: str,
    outcome: AuditOutcome,
    actor_user_id: uuid.UUID | None,
    target_type: str | None,
    target_id: str | None,
    details: Mapping[str, Any] | None,
) -> AuditEvent:
    ip = user_agent = request_id = None
    if request is not None:
        ip = client_ip(request, request.app.state.settings.trusted_proxy_hops)
        user_agent = (request.headers.get("user-agent") or "")[:256] or None
        request_id = getattr(request.state, "request_id", None)
    return AuditEvent(
        event_type=event_type,
        outcome=outcome,
        actor_user_id=actor_user_id,
        target_type=target_type,
        target_id=target_id,
        request_id=request_id,
        ip=ip,
        user_agent=user_agent,
        details=sanitize_details(details),
    )


def add_audit(
    db: Session,
    request: Request | None,
    *,
    event_type: str,
    outcome: AuditOutcome,
    actor_user_id: uuid.UUID | None = None,
    target_type: str | None = None,
    target_id: str | None = None,
    details: Mapping[str, Any] | None = None,
) -> None:
    """Registra na transação corrente; quem chama confirma (commit) junto com a mudança."""
    db.add(
        _event(
            request,
            event_type=event_type,
            outcome=outcome,
            actor_user_id=actor_user_id,
            target_type=target_type,
            target_id=target_id,
            details=details,
        )
    )


def record_audit(
    request: Request,
    *,
    event_type: str,
    outcome: AuditOutcome,
    actor_user_id: uuid.UUID | None = None,
    target_type: str | None = None,
    target_id: str | None = None,
    details: Mapping[str, Any] | None = None,
) -> None:
    """Registra em transação própria (sobrevive ao desfazer do pedido)."""
    event = _event(
        request,
        event_type=event_type,
        outcome=outcome,
        actor_user_id=actor_user_id,
        target_type=target_type,
        target_id=target_id,
        details=details,
    )
    with request.app.state.session_factory() as session:
        session.add(event)
        session.commit()
