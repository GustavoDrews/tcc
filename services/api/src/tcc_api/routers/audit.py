"""Leitura da trilha de auditoria (somente `audit.read`)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select

from tcc_api.deps import AuthContext, DbSession, require_permission
from tcc_api.models import AuditEvent, AuditOutcome
from tcc_api.schemas import AuditEventOut
from tcc_api.security.rbac import Permission

router = APIRouter(prefix="/api/v1", tags=["audit"])
Reader = Annotated[AuthContext, Depends(require_permission(Permission.AUDIT_READ))]


@router.get("/audit-events", response_model=list[AuditEventOut])
def list_audit_events(
    db: DbSession,
    _: Reader,
    event_type: Annotated[str | None, Query(alias="eventType", max_length=60)] = None,
    actor_user_id: Annotated[uuid.UUID | None, Query(alias="actorUserId")] = None,
    outcome: AuditOutcome | None = None,
    since: datetime | None = None,
    until: datetime | None = None,
    before_id: Annotated[int | None, Query(alias="beforeId", ge=1)] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> list[AuditEventOut]:
    """Mais recentes primeiro. Paginação por chave: passe o menor `id` recebido em `beforeId`."""
    statement = select(AuditEvent).order_by(AuditEvent.id.desc()).limit(limit)
    if event_type:
        statement = statement.where(AuditEvent.event_type == event_type)
    if actor_user_id:
        statement = statement.where(AuditEvent.actor_user_id == actor_user_id)
    if outcome:
        statement = statement.where(AuditEvent.outcome == outcome)
    if since:
        statement = statement.where(AuditEvent.occurred_at >= since)
    if until:
        statement = statement.where(AuditEvent.occurred_at < until)
    if before_id:
        statement = statement.where(AuditEvent.id < before_id)
    return [AuditEventOut.model_validate(event) for event in db.scalars(statement)]
