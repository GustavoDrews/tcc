"""Cobranças pelo relayer: criação (individual ou em lote, uma chamada por medidor) e cancelamento."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Request, Response

from tcc_api.deps import AuthContext, DbSession, IdempotencyKey, require_permission
from tcc_api.models import OperationKind
from tcc_api.schemas import UINT_LIMIT, CreateBillRequest, OperationOut, ReasonRequest
from tcc_api.security.rbac import Permission
from tcc_api.services.operations import SPECS, execute

router = APIRouter(prefix="/api/v1", tags=["bills"])
BillId = Annotated[int, Path(ge=1, lt=UINT_LIMIT)]


@router.post("/bills", response_model=OperationOut, status_code=201)
def create_bill(
    body: CreateBillRequest,
    request: Request,
    response: Response,
    db: DbSession,
    auth: Annotated[AuthContext, Depends(require_permission(Permission.BILLS_CREATE))],
    key: IdempotencyKey,
) -> OperationOut:
    """`createBill`. O contrato valida período, tarifa, sobreposição e leitura de entrada; devolve `result.billId`."""
    args = [body.meter_id, body.start_reading_index, body.end_reading_index, body.due_date]
    return execute(
        request, response, db, auth, SPECS[OperationKind.CREATE_BILL], args, body.model_dump(by_alias=True), key
    )


@router.post("/bills/{bill_id}/cancel", response_model=OperationOut, status_code=201)
def cancel_bill(
    bill_id: BillId,
    body: ReasonRequest,
    request: Request,
    response: Response,
    db: DbSession,
    auth: Annotated[AuthContext, Depends(require_permission(Permission.BILLS_CANCEL))],
    key: IdempotencyKey,
) -> OperationOut:
    """`cancelBill`: só cobrança não paga, sem estorno; o motivo vai para o evento."""
    params = {"billId": bill_id, **body.model_dump(by_alias=True)}
    return execute(request, response, db, auth, SPECS[OperationKind.CANCEL_BILL], [bill_id, body.reason], params, key)
