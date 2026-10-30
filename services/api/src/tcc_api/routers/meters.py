"""Operações sobre medidores e clientes, executadas pelo relayer. Cada rota tem a sua permissão (matriz em docs)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Request, Response

from tcc_api.chain.encoding import text_to_bytes32
from tcc_api.deps import AuthContext, DbSession, IdempotencyKey, require_permission
from tcc_api.models import OperationKind
from tcc_api.schemas import (
    UINT_LIMIT,
    CustomerRequest,
    FirmwareVersionRequest,
    OperationOut,
    ReasonRequest,
    RegisterMeterRequest,
)
from tcc_api.security.rbac import Permission
from tcc_api.services.operations import SPECS, execute

router = APIRouter(prefix="/api/v1", tags=["meters"])
MeterId = Annotated[int, Path(ge=1, lt=UINT_LIMIT)]


def _by(permission: Permission) -> object:
    return Depends(require_permission(permission))


@router.post("/meters", response_model=OperationOut, status_code=201)
def register_meter(
    body: RegisterMeterRequest,
    request: Request,
    response: Response,
    db: DbSession,
    auth: Annotated[AuthContext, _by(Permission.METERS_REGISTER)],
    key: IdempotencyKey,
) -> OperationOut:
    """`registerMeter`. A resposta traz o `meterId` criado em `result` quando confirmada."""
    args = [text_to_bytes32(body.device_id), text_to_bytes32(body.device_identity), body.firmware_version]
    return execute(
        request, response, db, auth, SPECS[OperationKind.REGISTER_METER], args, body.model_dump(by_alias=True), key
    )


@router.put("/meters/{meter_id}/customer", response_model=OperationOut, status_code=201)
def set_customer(
    meter_id: MeterId,
    body: CustomerRequest,
    request: Request,
    response: Response,
    db: DbSession,
    auth: Annotated[AuthContext, _by(Permission.CUSTOMER_ASSIGN)],
    key: IdempotencyKey,
) -> OperationOut:
    """`setMeterCustomer`: associa o PRIMEIRO cliente (com cliente diferente já associado, o contrato recusa)."""
    params = {"meterId": meter_id, **body.model_dump(by_alias=True)}
    return execute(
        request, response, db, auth, SPECS[OperationKind.SET_METER_CUSTOMER], [meter_id, body.customer], params, key
    )


@router.put("/meters/{meter_id}/firmware-version", response_model=OperationOut, status_code=201)
def set_firmware_version(
    meter_id: MeterId,
    body: FirmwareVersionRequest,
    request: Request,
    response: Response,
    db: DbSession,
    auth: Annotated[AuthContext, _by(Permission.METERS_SET_FIRMWARE_VERSION)],
    key: IdempotencyKey,
) -> OperationOut:
    """`setMeterFirmwareVersion`: corrige a versão INFORMATIVA do cadastro (não atualiza nada no dispositivo)."""
    params = {"meterId": meter_id, **body.model_dump(by_alias=True)}
    spec = SPECS[OperationKind.SET_METER_FIRMWARE_VERSION]
    return execute(request, response, db, auth, spec, [meter_id, body.firmware_version], params, key)


@router.post("/meters/{meter_id}/activate", response_model=OperationOut, status_code=201)
def activate_meter(
    meter_id: MeterId,
    request: Request,
    response: Response,
    db: DbSession,
    auth: Annotated[AuthContext, _by(Permission.METERS_SET_ACTIVE)],
    key: IdempotencyKey,
) -> OperationOut:
    """`activateMeter`: volta a aceitar leituras. Não religa o fornecimento de energia."""
    spec = SPECS[OperationKind.ACTIVATE_METER]
    return execute(request, response, db, auth, spec, [meter_id], {"meterId": meter_id}, key)


@router.post("/meters/{meter_id}/deactivate", response_model=OperationOut, status_code=201)
def deactivate_meter(
    meter_id: MeterId,
    request: Request,
    response: Response,
    db: DbSession,
    auth: Annotated[AuthContext, _by(Permission.METERS_SET_ACTIVE)],
    key: IdempotencyKey,
) -> OperationOut:
    """`deactivateMeter`: o contrato deixa de aceitar leituras. NÃO é corte de fornecimento (sem relé nem atuador)."""
    spec = SPECS[OperationKind.DEACTIVATE_METER]
    return execute(request, response, db, auth, spec, [meter_id], {"meterId": meter_id}, key)


@router.post("/meters/{meter_id}/tamper/clear", response_model=OperationOut, status_code=201)
def clear_tamper(
    meter_id: MeterId,
    body: ReasonRequest,
    request: Request,
    response: Response,
    db: DbSession,
    auth: Annotated[AuthContext, _by(Permission.TAMPER_CLEAR)],
    key: IdempotencyKey,
) -> OperationOut:
    """`clearTamper`: regulariza a violação depois da vistoria; o motivo vai para o evento público."""
    params = {"meterId": meter_id, **body.model_dump(by_alias=True)}
    return execute(request, response, db, auth, SPECS[OperationKind.CLEAR_TAMPER], [meter_id, body.reason], params, key)


@router.post("/meters/{meter_id}/customer-change", response_model=OperationOut, status_code=201)
def propose_customer_change(
    meter_id: MeterId,
    body: CustomerRequest,
    request: Request,
    response: Response,
    db: DbSession,
    auth: Annotated[AuthContext, _by(Permission.CUSTOMER_CHANGE)],
    key: IdempotencyKey,
) -> OperationOut:
    """`proposeMeterCustomer`: abre o aviso público de 7 dias (ou o cliente atual aceita antes)."""
    params = {"meterId": meter_id, **body.model_dump(by_alias=True)}
    spec = SPECS[OperationKind.PROPOSE_METER_CUSTOMER]
    return execute(request, response, db, auth, spec, [meter_id, body.customer], params, key)


@router.delete("/meters/{meter_id}/customer-change", response_model=OperationOut, status_code=201)
def cancel_customer_change(
    meter_id: MeterId,
    request: Request,
    response: Response,
    db: DbSession,
    auth: Annotated[AuthContext, _by(Permission.CUSTOMER_CHANGE)],
    key: IdempotencyKey,
) -> OperationOut:
    """`cancelMeterCustomerChange`: retira a troca pendente."""
    spec = SPECS[OperationKind.CANCEL_METER_CUSTOMER_CHANGE]
    return execute(request, response, db, auth, spec, [meter_id], {"meterId": meter_id}, key)


@router.post("/meters/{meter_id}/customer-change/apply", response_model=OperationOut, status_code=201)
def apply_customer_change(
    meter_id: MeterId,
    request: Request,
    response: Response,
    db: DbSession,
    auth: Annotated[AuthContext, _by(Permission.CUSTOMER_CHANGE)],
    key: IdempotencyKey,
) -> OperationOut:
    """`applyMeterCustomerChange`: vale depois do aviso (o contrato confere o prazo)."""
    spec = SPECS[OperationKind.APPLY_METER_CUSTOMER_CHANGE]
    return execute(request, response, db, auth, spec, [meter_id], {"meterId": meter_id}, key)
