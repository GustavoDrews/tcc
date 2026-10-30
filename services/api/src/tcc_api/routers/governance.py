"""Transações de governança assinadas pelo owner (tarifa, autorizar/revogar operador): a API só confere e registra."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from tcc_api.deps import AuthContext, DbSession, require_permission
from tcc_api.schemas import GovernanceConfirm, OperationOut
from tcc_api.security.rbac import Permission
from tcc_api.services import governance as governance_service

router = APIRouter(prefix="/api/v1", tags=["governance"])


@router.post("/governance/transactions", response_model=OperationOut, status_code=201)
def confirm_transaction(
    body: GovernanceConfirm,
    request: Request,
    response: Response,
    db: DbSession,
    auth: Annotated[AuthContext, Depends(require_permission(Permission.GOVERNANCE_CONFIRM))],
) -> OperationOut:
    """Registra por evidência uma transação do owner já minerada. Repetir o mesmo hash devolve o registro (200)."""
    return governance_service.confirm_transaction(request, response, db, auth, body.tx_hash)
