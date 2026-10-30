"""Operações on-chain pedidas por funcionários.

Fluxo de cada pedido (todas as regras do negócio continuam no contrato; aqui só se garante que nada é perdido ou
duplicado):
1. a chave de idempotência identifica o pedido: repetir não envia outra transação;
2. o pedido é gravado `pending`; a simulação (`eth_call`) mostra o que o contrato diz antes de gastar gás;
3. sob uma trava do PostgreSQL: lê o nonce, assina, GRAVA a transação assinada (hash, nonce e bytes) e só então envia.
   Se a API cair no meio, os mesmos bytes podem ser reenviados com segurança; reassinar duplicaria;
4. fora da trava, espera o receipt: confirmado, revertido ou, no prazo, "desconhecido" (sem reenvio automático).
"""

from __future__ import annotations

import hashlib
import json
import logging
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from fastapi import Request, Response
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from tcc_api.audit import add_audit
from tcc_api.chain.client import (
    ChainClient,
    ChainUnavailable,
    ContractRevert,
    InsufficientFunds,
    RpcRejected,
)
from tcc_api.chain.relayer import Relayer
from tcc_api.deps import AuthContext, now_of
from tcc_api.errors import AppError
from tcc_api.models import AuditOutcome, ChainOperation, OperationKind, OperationState, User
from tcc_api.schemas import OperationOut
from tcc_api.security.rbac import Permission

logger = logging.getLogger("tcc_api.operations")

# Trava consultiva: só um pedido por vez lê o nonce, assina, grava e envia.
RELAYER_LOCK_KEY = 7_101_002


@dataclass(frozen=True)
class OperationSpec:
    kind: OperationKind
    function: str
    permission: Permission
    # Evento que traz o identificador criado (meterId, billId) e o nome do campo na resposta.
    result_event: str | None = None
    result_key: str | None = None


SPECS: dict[OperationKind, OperationSpec] = {
    spec.kind: spec
    for spec in (
        OperationSpec(
            OperationKind.REGISTER_METER, "registerMeter", Permission.METERS_REGISTER, "MeterRegistered", "meterId"
        ),
        OperationSpec(OperationKind.SET_METER_CUSTOMER, "setMeterCustomer", Permission.CUSTOMER_ASSIGN),
        OperationSpec(OperationKind.PROPOSE_METER_CUSTOMER, "proposeMeterCustomer", Permission.CUSTOMER_CHANGE),
        OperationSpec(
            OperationKind.APPLY_METER_CUSTOMER_CHANGE, "applyMeterCustomerChange", Permission.CUSTOMER_CHANGE
        ),
        OperationSpec(
            OperationKind.CANCEL_METER_CUSTOMER_CHANGE, "cancelMeterCustomerChange", Permission.CUSTOMER_CHANGE
        ),
        OperationSpec(OperationKind.ACTIVATE_METER, "activateMeter", Permission.METERS_SET_ACTIVE),
        OperationSpec(OperationKind.DEACTIVATE_METER, "deactivateMeter", Permission.METERS_SET_ACTIVE),
        OperationSpec(
            OperationKind.SET_METER_FIRMWARE_VERSION, "setMeterFirmwareVersion", Permission.METERS_SET_FIRMWARE_VERSION
        ),
        OperationSpec(OperationKind.CLEAR_TAMPER, "clearTamper", Permission.TAMPER_CLEAR),
        OperationSpec(OperationKind.CREATE_BILL, "createBill", Permission.BILLS_CREATE, "BillCreated", "billId"),
        OperationSpec(OperationKind.CANCEL_BILL, "cancelBill", Permission.BILLS_CANCEL),
    )
}

# Erro do contrato -> código HTTP. Conflito com o estado atual = 409; dado inválido = 422; inexistente = 404.
CONTRACT_ERROR_STATUS: dict[str, int] = {
    **dict.fromkeys(("InvalidMeter", "BillNotFound"), 404),
    **dict.fromkeys(
        (
            "DeviceAlreadyRegistered",
            "BillAlreadyExists",
            "BillAlreadyPaid",
            "BillAlreadyCancelled",
            "CustomerChangeRequiresNotice",
            "NoPendingCustomerChange",
            "CustomerChangeNoticeNotElapsed",
            "CustomerNotAssigned",
            "ReadingsBeforeCustomerPeriod",
            "ZeroConsumption",
            "EnergyCounterDecreased",
            "MeterInactive",
            "TamperNotDetected",
        ),
        409,
    ),
    **dict.fromkeys(
        (
            "ZeroValue",
            "ZeroAddress",
            "InvalidBillPeriod",
            "InvalidDueDate",
            "BillAmountOverflow",
            "TariffNotSet",
            "EmptyCancelReason",
            "EmptyTamperClearReason",
        ),
        422,
    ),
    # Problema de operação (a conta da API não está autorizada ou o contrato está pausado), não do usuário.
    **dict.fromkeys(("NotOperator", "NotOwner", "ContractPaused"), 503),
}
_OPEN_STATES = (OperationState.PENDING, OperationState.SUBMITTED, OperationState.UNKNOWN)


@contextmanager
def relayer_lock(engine: Engine) -> Iterator[None]:
    """Trava de transação do PostgreSQL: some quando o bloco termina, dá certo ou erro, e quando a conexão cai."""
    with engine.begin() as connection:
        connection.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": RELAYER_LOCK_KEY})
        yield


def hash_request(kind: OperationKind, params: dict[str, Any]) -> bytes:
    canonical = json.dumps({"kind": kind.value, "params": params}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode()).digest()


def _touch(operation: ChainOperation, now: datetime) -> None:
    operation.updated_at = now


def _audit(db: Session, request: Request, operation: ChainOperation, event_type: str, outcome: AuditOutcome) -> None:
    add_audit(
        db,
        request,
        event_type=event_type,
        outcome=outcome,
        actor_user_id=operation.requested_by,
        target_type="operation",
        target_id=str(operation.id),
        details={
            "operation_kind": operation.kind.value,
            "operation_id": str(operation.id),
            "tx_hash": operation.tx_hash,
            "reason": operation.error_code,
        },
    )


def _fail(
    db: Session,
    request: Request,
    operation: ChainOperation,
    code: str,
    *,
    contract_error: str | None = None,
    message: str | None = None,
) -> None:
    operation.state = OperationState.FAILED
    operation.error_code = code
    operation.error_message = (message or "")[:300] or None
    if contract_error:
        operation.result = {"contractError": contract_error}
    _touch(operation, now_of(request))
    _audit(db, request, operation, "operation.failed", AuditOutcome.FAILURE)
    db.commit()


def _fail_unsent(
    db: Session, request: Request, operation: ChainOperation, code: str, *, message: str | None = None
) -> None:
    """O nó recusou o envio: a transação nunca existiu na rede, então hash, bytes e nonce não entram na história."""
    operation.tx_hash = None
    operation.raw_transaction = None
    operation.nonce = None
    _fail(db, request, operation, code, message=message)


def _confirm(db: Session, request: Request, chain: ChainClient, operation: ChainOperation, receipt: Any) -> None:
    now = now_of(request)
    if receipt["status"] == 1:
        spec = SPECS.get(operation.kind)
        result: dict[str, Any] | None = None
        if spec and spec.result_event and spec.result_key:
            events = chain.events(receipt, spec.result_event)
            if events:
                result = {spec.result_key: int(events[0][spec.result_key])}
        operation.state = OperationState.CONFIRMED
        operation.block_number = int(receipt["blockNumber"])
        operation.confirmed_at = now
        operation.result = result
        operation.error_code = None
        _touch(operation, now)
        _audit(db, request, operation, "operation.confirmed", AuditOutcome.SUCCESS)
    else:
        operation.state = OperationState.FAILED
        operation.block_number = int(receipt["blockNumber"])
        operation.error_code = "reverted"
        _touch(operation, now)
        _audit(db, request, operation, "operation.failed", AuditOutcome.FAILURE)
    db.commit()


def _mark_unknown(db: Session, request: Request, operation: ChainOperation) -> None:
    if operation.state != OperationState.UNKNOWN:
        operation.state = OperationState.UNKNOWN
        _touch(operation, now_of(request))
        _audit(db, request, operation, "operation.unknown", AuditOutcome.FAILURE)
        db.commit()


def _components(request: Request) -> tuple[ChainClient, Relayer]:
    chain: ChainClient | None = getattr(request.app.state, "chain", None)
    relayer: Relayer | None = getattr(request.app.state, "relayer", None)
    if chain is None or relayer is None:
        raise AppError(503, "relayer_not_configured", "A conta operacional da API não está configurada.")
    return chain, relayer


def _send_signed(db: Session, request: Request, chain: ChainClient, operation: ChainOperation, raw: bytes) -> bool:
    """Envia os bytes já gravados. Devolve False se a operação falhou de forma definitiva."""
    try:
        chain.send_raw(raw)
    except InsufficientFunds:
        _fail_unsent(
            db, request, operation, "insufficient_funds", message="A conta operacional não tem saldo para o gás."
        )
        return False
    except RpcRejected as error:
        text_ = error.message.lower()
        if "already known" in text_ or "known transaction" in text_ or "already imported" in text_:
            return True  # o nó já tem esta transação: seguir e esperar o receipt
        code = "nonce_conflict" if "nonce too low" in text_ else "rpc_rejected"
        _fail_unsent(db, request, operation, code, message=error.message)
        return False
    except ChainUnavailable:
        logger.warning("envio da operação %s sem resposta do nó; ficará como desconhecida", operation.id)
    return True


def _submit(request: Request, db: Session, operation: ChainOperation, spec: OperationSpec, args: list[Any]) -> None:
    """Simula, assina, grava e envia, sob a trava. Deixa a operação `pending` se o nó estiver fora antes do envio."""
    chain, relayer = _components(request)
    settings = request.app.state.settings
    try:
        with relayer_lock(request.app.state.engine):
            try:
                chain.simulate(spec.function, args, relayer.address)
                nonce = chain.pending_nonce(relayer.address)
                signed = chain.sign(spec.function, args, relayer.account, nonce)
            except ContractRevert as error:
                _fail(db, request, operation, "simulation_reverted", contract_error=error.name, message=error.data)
                return
            except InsufficientFunds:
                _fail(
                    db,
                    request,
                    operation,
                    "insufficient_funds",
                    message="A conta operacional não tem saldo para o gás.",
                )
                return
            operation.signer_address = relayer.address
            operation.nonce = signed.nonce
            operation.raw_transaction = signed.raw
            operation.tx_hash = signed.hash
            operation.state = OperationState.SUBMITTED
            _touch(operation, now_of(request))
            _audit(db, request, operation, "operation.submitted", AuditOutcome.SUCCESS)
            db.commit()  # a transação assinada é gravada ANTES do envio
            if not _send_signed(db, request, chain, operation, signed.raw):
                return
    except ChainUnavailable as error:
        raise AppError(503, "chain_unavailable", "O nó da rede não respondeu. Tente novamente.") from error

    receipt = None
    try:
        receipt = chain.wait_receipt(
            operation.tx_hash or "", timeout=settings.receipt_timeout_seconds, poll=settings.receipt_poll_seconds
        )
    except ChainUnavailable:
        receipt = None
    if receipt is None:
        _mark_unknown(db, request, operation)
    else:
        _confirm(db, request, chain, operation, receipt)


def refresh_operation(request: Request, db: Session, operation: ChainOperation) -> ChainOperation:
    """Reconcilia uma operação em aberto com a cadeia (lido ao consultar; nunca reenvia uma NOVA transação)."""
    if operation.state not in _OPEN_STATES:
        return operation
    chain, _ = _components(request)
    settings = request.app.state.settings
    now = now_of(request)
    try:
        if operation.chain_epoch != chain.epoch():
            _fail(db, request, operation, "chain_reset", message="A cadeia foi recriada depois deste pedido.")
            return operation
        age = now - operation.updated_at
        if operation.tx_hash is None:
            if age > timedelta(seconds=settings.operation_drop_after_seconds):
                _fail(db, request, operation, "abandoned", message="O pedido não chegou a ser enviado.")
            return operation
        receipt = chain.receipt(operation.tx_hash)
        if receipt is not None:
            _confirm(db, request, chain, operation, receipt)
        elif chain.transaction(operation.tx_hash) is not None:
            _mark_unknown(db, request, operation)  # no nó, ainda não minerada
        elif age > timedelta(seconds=settings.operation_drop_after_seconds):
            _fail(db, request, operation, "dropped", message="A transação não foi encontrada na rede.")
        else:
            _mark_unknown(db, request, operation)
            if operation.raw_transaction and age > timedelta(seconds=settings.rebroadcast_after_seconds):
                _send_signed(db, request, chain, operation, bytes(operation.raw_transaction))  # mesmos bytes: seguro
    except ChainUnavailable:
        pass  # sem resposta do nó: fica como está e a próxima consulta tenta de novo
    return operation


def _existing(db: Session, user_id: uuid.UUID, key: str) -> ChainOperation | None:
    return db.scalar(
        select(ChainOperation).where(ChainOperation.requested_by == user_id, ChainOperation.idempotency_key == key)
    )


def _replay(
    request: Request, db: Session, existing: ChainOperation, request_hash: bytes, spec: OperationSpec, args: list[Any]
) -> ChainOperation:
    if bytes(existing.request_hash) != request_hash:
        raise AppError(409, "idempotency_conflict", "Esta chave de idempotência já foi usada com outro pedido.")
    if existing.state == OperationState.PENDING and existing.tx_hash is None:
        _submit(request, db, existing, spec, args)  # retomar o que não chegou a ser assinado
        return existing
    return refresh_operation(request, db, existing)


def failure_error(operation: ChainOperation) -> AppError:
    contract_error = (operation.result or {}).get("contractError")
    details: dict[str, Any] = {"operationId": str(operation.id)}
    if operation.error_code in {"simulation_reverted", "reverted"}:
        status = CONTRACT_ERROR_STATUS.get(contract_error or "", 422)
        details["contractError"] = contract_error
        if contract_error in {"NotOperator", "NotOwner"}:
            return AppError(
                503,
                "relayer_not_authorized",
                "A conta operacional da API não está autorizada no contrato.",
                details=details,
            )
        return AppError(status, "contract_revert", "A operação não foi aceita pelo contrato.", details=details)
    if operation.error_code == "insufficient_funds":
        return AppError(
            503, "relayer_without_funds", "A conta operacional da API está sem saldo para o gás.", details=details
        )
    details["reason"] = operation.error_code
    return AppError(
        409,
        "operation_failed",
        "A operação não foi concluída. Se necessário, repita com uma nova chave.",
        details=details,
    )


def to_out(operation: ChainOperation, username: str) -> OperationOut:
    return OperationOut(
        id=operation.id,
        kind=operation.kind,
        state=operation.state,
        requested_by=operation.requested_by,
        requested_by_username=username,
        params=operation.params,
        signer_address=operation.signer_address,
        nonce=operation.nonce,
        tx_hash=operation.tx_hash,
        block_number=operation.block_number,
        result=operation.result,
        error_code=operation.error_code,
        error_message=operation.error_message,
        created_at=operation.created_at,
        updated_at=operation.updated_at,
        confirmed_at=operation.confirmed_at,
    )


def execute(
    request: Request,
    response: Response,
    db: Session,
    auth: AuthContext,
    spec: OperationSpec,
    args: list[Any],
    params: dict[str, Any],
    key: str,
) -> OperationOut:
    """Ponto único dos endpoints de escrita: devolve a operação (201 confirmada, 202 em andamento) ou o erro."""
    chain, _ = _components(request)
    request_hash = hash_request(spec.kind, params)
    existing = _existing(db, auth.user.id, key)
    replayed = existing is not None
    try:
        epoch = chain.epoch()
    except ChainUnavailable as error:
        raise AppError(503, "chain_unavailable", "O nó da rede não respondeu. Tente novamente.") from error

    if existing is not None:
        operation = _replay(request, db, existing, request_hash, spec, args)
    else:
        operation = ChainOperation(
            id=uuid.uuid4(),
            kind=spec.kind,
            state=OperationState.PENDING,
            requested_by=auth.user.id,
            idempotency_key=key,
            request_hash=request_hash,
            params=params,
            chain_epoch=epoch,
            created_at=now_of(request),
            updated_at=now_of(request),
        )
        db.add(operation)
        try:
            db.commit()
        except IntegrityError:  # o mesmo pedido chegou duas vezes ao mesmo tempo
            db.rollback()
            found = _existing(db, auth.user.id, key)
            if found is None:
                raise
            replayed = True
            operation = _replay(request, db, found, request_hash, spec, args)
        else:
            _submit(request, db, operation, spec, args)

    if operation.state == OperationState.FAILED:
        raise failure_error(operation)
    response.status_code = (
        201
        if operation.state == OperationState.CONFIRMED and not replayed
        else (200 if operation.state == OperationState.CONFIRMED else 202)
    )
    return to_out(operation, auth.user.username)


# -- consulta ------------------------------------------------------------------------------------------------------
def list_operations(
    db: Session,
    auth: AuthContext,
    *,
    kind: OperationKind | None,
    state: OperationState | None,
    requested_by: uuid.UUID | None,
    before: datetime | None,
    limit: int,
) -> list[OperationOut]:
    statement = (
        select(ChainOperation, User.username)
        .join(User, User.id == ChainOperation.requested_by)
        .order_by(ChainOperation.created_at.desc(), ChainOperation.id.desc())
        .limit(limit)
    )
    if Permission.OPERATIONS_READ_ALL not in auth.permissions:
        statement = statement.where(ChainOperation.requested_by == auth.user.id)  # só as próprias
    elif requested_by is not None:
        statement = statement.where(ChainOperation.requested_by == requested_by)
    if kind is not None:
        statement = statement.where(ChainOperation.kind == kind)
    if state is not None:
        statement = statement.where(ChainOperation.state == state)
    if before is not None:
        statement = statement.where(ChainOperation.created_at < before)
    return [to_out(operation, username) for operation, username in db.execute(statement).all()]


def get_operation(request: Request, db: Session, auth: AuthContext, operation_id: uuid.UUID) -> OperationOut:
    found = db.execute(
        select(ChainOperation, User.username)
        .join(User, User.id == ChainOperation.requested_by)
        .where(ChainOperation.id == operation_id)
    ).one_or_none()
    # Quem só vê as próprias recebe 404 para a dos outros: não revela que ela existe.
    if found is None or (
        Permission.OPERATIONS_READ_ALL not in auth.permissions and found[0].requested_by != auth.user.id
    ):
        raise AppError(404, "not_found", "Operação não encontrada.")
    operation, username = found
    return to_out(refresh_operation(request, db, operation), username)
