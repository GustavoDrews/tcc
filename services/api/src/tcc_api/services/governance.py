"""Registro de transações de governança assinadas pelo owner (tarifa e operadores).

A API não executa nada aqui: o administrador assina no navegador, informa o hash, e este serviço só confere a
evidência na cadeia e guarda quem informou. O registro prova quem informou a transação, não quem controla a
chave do owner.
"""

from __future__ import annotations

import uuid

from fastapi import Request, Response
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from tcc_api.audit import add_audit
from tcc_api.chain.client import ChainClient, ChainUnavailable
from tcc_api.chain.evidence import EvidenceError, verify_governance_transaction
from tcc_api.deps import AuthContext, now_of
from tcc_api.errors import AppError
from tcc_api.models import AuditOutcome, ChainOperation, OperationState, User
from tcc_api.schemas import OperationOut
from tcc_api.services.operations import hash_request, to_out

_STATUS = {
    "transaction_not_confirmed": 409,
    "transaction_failed": 422,
    "not_owner_transaction": 422,
    "unsupported_transaction": 422,
}


def confirm_transaction(
    request: Request, response: Response, db: Session, auth: AuthContext, tx_hash: str
) -> OperationOut:
    chain: ChainClient | None = getattr(request.app.state, "chain", None)
    if chain is None:
        raise AppError(503, "chain_unavailable", "A conexão com a rede não está configurada.")
    tx_hash = tx_hash.lower()

    already = db.scalar(select(ChainOperation).where(ChainOperation.tx_hash == tx_hash))
    if already is not None:  # a mesma transação nunca é registrada duas vezes
        response.status_code = 200
        return to_out(already, _username(db, already.requested_by))

    try:
        evidence = verify_governance_transaction(chain, tx_hash)
        epoch = chain.epoch()
    except EvidenceError as error:
        raise AppError(_STATUS.get(error.code, 422), error.code, error.message) from error
    except ChainUnavailable as error:
        raise AppError(503, "chain_unavailable", "O nó da rede não respondeu. Tente novamente.") from error

    now = now_of(request)
    operation = ChainOperation(
        id=uuid.uuid4(),
        kind=evidence.kind,
        state=OperationState.CONFIRMED,
        requested_by=auth.user.id,
        idempotency_key=f"gov-{tx_hash}",
        request_hash=hash_request(evidence.kind, evidence.params),
        params=evidence.params,
        chain_epoch=epoch,
        signer_address=evidence.signer,
        tx_hash=tx_hash,
        block_number=evidence.block_number,
        created_at=now,
        updated_at=now,
        confirmed_at=now,
    )
    db.add(operation)
    add_audit(
        db,
        request,
        event_type="governance.confirmed",
        outcome=AuditOutcome.SUCCESS,
        actor_user_id=auth.user.id,
        target_type="operation",
        target_id=str(operation.id),
        details={"operation_kind": evidence.kind.value, "operation_id": str(operation.id), "tx_hash": tx_hash},
    )
    try:
        db.commit()
    except IntegrityError:  # outro administrador registrou a mesma transação neste instante
        db.rollback()
        found = db.scalar(select(ChainOperation).where(ChainOperation.tx_hash == tx_hash))
        if found is None:
            raise
        response.status_code = 200
        return to_out(found, _username(db, found.requested_by))
    response.status_code = 201
    return to_out(operation, auth.user.username)


def _username(db: Session, user_id: uuid.UUID) -> str:
    user = db.get(User, user_id)
    return user.username if user else "?"
