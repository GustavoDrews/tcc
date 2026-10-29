"""Histórico das operações: quem pediu, o quê, e a transação correspondente."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request

from tcc_api.deps import AuthContext, DbSession, require_any_permission
from tcc_api.models import OperationKind, OperationState
from tcc_api.schemas import OperationOut
from tcc_api.security.rbac import Permission
from tcc_api.services import operations as operations_service

router = APIRouter(prefix="/api/v1", tags=["operations"])
# Quem tem `operations.read_all` vê tudo; quem só tem `operations.read_own` vê as próprias.
Reader = Annotated[
    AuthContext, Depends(require_any_permission(Permission.OPERATIONS_READ_ALL, Permission.OPERATIONS_READ_OWN))
]


@router.get("/operations", response_model=list[OperationOut])
def list_operations(
    db: DbSession,
    auth: Reader,
    kind: OperationKind | None = None,
    state: OperationState | None = None,
    requested_by: Annotated[uuid.UUID | None, Query(alias="requestedBy")] = None,
    before: datetime | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[OperationOut]:
    return operations_service.list_operations(
        db, auth, kind=kind, state=state, requested_by=requested_by, before=before, limit=limit
    )


@router.get("/operations/{operation_id}", response_model=OperationOut)
def get_operation(operation_id: uuid.UUID, request: Request, db: DbSession, auth: Reader) -> OperationOut:
    """Se a operação ainda está em aberto, reconcilia com a cadeia antes de responder."""
    return operations_service.get_operation(request, db, auth, operation_id)
