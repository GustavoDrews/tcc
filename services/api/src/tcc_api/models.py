"""Modelo relacional (6 tabelas). A cadeia continua sendo a fonte de verdade de medidores, clientes e faturas:
aqui ficam só usuários, sessões, carteiras de operador, operações pedidas à cadeia, auditoria e limite de login.

Nada é apagado: usuários são desativados, operações e auditoria só crescem.
"""

from __future__ import annotations

import enum
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Identity,
    Index,
    LargeBinary,
    MetaData,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

NAMING_CONVENTION = {
    "ix": "ix_%(table_name)s_%(column_0_N_name)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMING_CONVENTION)


class Role(enum.StrEnum):
    ADMIN = "admin"
    MANAGER = "manager"
    EMPLOYEE = "employee"


class OperationKind(enum.StrEnum):
    # Executadas pelo relayer (chave de operador).
    REGISTER_METER = "register_meter"
    SET_METER_CUSTOMER = "set_meter_customer"
    PROPOSE_METER_CUSTOMER = "propose_meter_customer"
    APPLY_METER_CUSTOMER_CHANGE = "apply_meter_customer_change"
    CANCEL_METER_CUSTOMER_CHANGE = "cancel_meter_customer_change"
    ACTIVATE_METER = "activate_meter"
    DEACTIVATE_METER = "deactivate_meter"
    SET_METER_FIRMWARE_VERSION = "set_meter_firmware_version"
    CLEAR_TAMPER = "clear_tamper"
    CREATE_BILL = "create_bill"
    CANCEL_BILL = "cancel_bill"
    # Assinadas pelo owner no navegador; a API só confere a evidência e registra.
    SET_TARIFF = "set_tariff"
    AUTHORIZE_OPERATOR = "authorize_operator"
    REVOKE_OPERATOR = "revoke_operator"


class OperationState(enum.StrEnum):
    PENDING = "pending"
    SUBMITTED = "submitted"
    CONFIRMED = "confirmed"
    FAILED = "failed"
    UNKNOWN = "unknown"


class AuditOutcome(enum.StrEnum):
    SUCCESS = "success"
    DENIED = "denied"
    FAILURE = "failure"


def _enum(python_enum: type[enum.StrEnum], name: str) -> Enum:
    # VARCHAR + CHECK (sem tipo nativo do PostgreSQL): acrescentar um valor depois é uma migração simples.
    return Enum(
        python_enum,
        name=name,
        native_enum=False,
        create_constraint=True,
        length=40,
        values_callable=lambda members: [member.value for member in members],
    )


def _now() -> Any:
    return func.now()


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("gen_random_uuid()"))
    username: Mapped[str] = mapped_column(String(64), nullable=False)
    display_name: Mapped[str] = mapped_column(String(120), nullable=False)
    role: Mapped[Role] = mapped_column(_enum(Role, "user_role"), nullable=False)
    password_hash: Mapped[str] = mapped_column(Text, nullable=False)
    must_change_password: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    password_changed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=_now()
    )
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=_now())
    created_by: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("users.id", ondelete="RESTRICT"))
    deactivated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deactivated_by: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("users.id", ondelete="RESTRICT"))

    __table_args__ = (
        UniqueConstraint("username"),
        CheckConstraint(r"username ~ '^[a-z0-9][a-z0-9._-]{2,63}$'", name="username_format"),
        CheckConstraint(
            "(is_active AND deactivated_at IS NULL) OR (NOT is_active AND deactivated_at IS NOT NULL)",
            name="deactivation_consistent",
        ),
    )


class UserSession(Base):
    __tablename__ = "sessions"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("gen_random_uuid()"))
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    # Só o SHA-256 do token do cookie fica no banco. O token CSRF é derivado dele por HMAC e não é gravado.
    token_hash: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=_now())
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=_now())
    idle_expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    absolute_expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_reason: Mapped[str | None] = mapped_column(String(40))
    ip: Mapped[str | None] = mapped_column(String(45))
    user_agent: Mapped[str | None] = mapped_column(String(256))

    __table_args__ = (
        UniqueConstraint("token_hash"),
        CheckConstraint("octet_length(token_hash) = 32", name="hash_length"),
        Index("ix_sessions_active_by_user", "user_id", postgresql_where=text("revoked_at IS NULL")),
    )


class Wallet(Base):
    """Carteira de operador cadastrada pelo administrador. A autorização vale no contrato (`authorizedOperators`):
    aqui ficam só endereço, rótulo e autor, e o estado é sempre lido da cadeia."""

    __tablename__ = "wallets"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("gen_random_uuid()"))
    address: Mapped[str] = mapped_column(String(42), nullable=False)
    label: Mapped[str] = mapped_column(String(120), nullable=False)
    created_by: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=_now())

    __table_args__ = (
        CheckConstraint(
            "address ~ '^0x[0-9a-fA-F]{40}$' AND lower(address) <> '0x0000000000000000000000000000000000000000'",
            name="address_format",
        ),
        Index("uq_wallets_address_lower", func.lower(address), unique=True),
    )


class ChainOperation(Base):
    """Pedido de um funcionário à cadeia (ou transação do owner informada por um administrador)."""

    __tablename__ = "chain_operations"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("gen_random_uuid()"))
    kind: Mapped[OperationKind] = mapped_column(_enum(OperationKind, "operation_kind"), nullable=False)
    state: Mapped[OperationState] = mapped_column(
        _enum(OperationState, "operation_state"), nullable=False, server_default=OperationState.PENDING.value
    )
    requested_by: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(80), nullable=False)
    request_hash: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    # Parâmetros do pedido, sem segredo algum (endereços, ids, motivos).
    params: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, server_default=text("'{}'::jsonb"))
    # Identifica a cadeia (id, hash do bloco 0, contrato): `up.sh` e `--fresh` recriam a cadeia com o banco intacto.
    chain_epoch: Mapped[str] = mapped_column(String(120), nullable=False)
    signer_address: Mapped[str | None] = mapped_column(String(42))
    nonce: Mapped[int | None] = mapped_column(BigInteger)
    # Transação assinada, gravada antes do envio: reenviar os mesmos bytes é seguro; reassinar duplicaria.
    raw_transaction: Mapped[bytes | None] = mapped_column(LargeBinary)
    tx_hash: Mapped[str | None] = mapped_column(String(66))
    block_number: Mapped[int | None] = mapped_column(BigInteger)
    result: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    error_code: Mapped[str | None] = mapped_column(String(60))
    error_message: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=_now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=_now(), onupdate=_now()
    )
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint("requested_by", "idempotency_key"),
        CheckConstraint("tx_hash IS NULL OR tx_hash ~ '^0x[0-9a-f]{64}$'", name="tx_hash_format"),
        CheckConstraint(
            "state NOT IN ('submitted', 'confirmed', 'unknown') OR tx_hash IS NOT NULL", name="tx_hash_when_sent"
        ),
        # Único entre as não falhadas: um retry idêntico a uma tentativa perdida repete os mesmos bytes (assinatura
        # determinística) e, portanto, o mesmo hash.
        Index("uq_chain_operations_tx_hash", "tx_hash", unique=True, postgresql_where=text("state <> 'failed'")),
        Index("ix_chain_operations_requested_by_created_at", "requested_by", text("created_at DESC")),
        Index(
            "ix_chain_operations_open",
            "state",
            postgresql_where=text("state IN ('pending', 'submitted', 'unknown')"),
        ),
    )


class AuditEvent(Base):
    """Trilha append-only (o banco recusa UPDATE, DELETE e TRUNCATE). `details` só recebe chaves permitidas."""

    __tablename__ = "audit_events"

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=_now())
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("users.id", ondelete="RESTRICT"))
    event_type: Mapped[str] = mapped_column(String(60), nullable=False)
    outcome: Mapped[AuditOutcome] = mapped_column(_enum(AuditOutcome, "audit_outcome"), nullable=False)
    target_type: Mapped[str | None] = mapped_column(String(40))
    target_id: Mapped[str | None] = mapped_column(String(80))
    request_id: Mapped[str | None] = mapped_column(String(64))
    ip: Mapped[str | None] = mapped_column(String(45))
    user_agent: Mapped[str | None] = mapped_column(String(256))
    details: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, server_default=text("'{}'::jsonb"))

    __table_args__ = (
        Index("ix_audit_events_occurred_at", text("occurred_at DESC")),
        Index("ix_audit_events_event_type_occurred_at", "event_type", text("occurred_at DESC")),
        Index("ix_audit_events_actor_user_id_occurred_at", "actor_user_id", text("occurred_at DESC")),
    )


class RateLimitHit(Base):
    """Falhas de login recentes. `bucket` é um hash (usuário+IP ou IP): nunca o nome de usuário em claro."""

    __tablename__ = "rate_limit_hits"

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    bucket: Mapped[str] = mapped_column(String(80), nullable=False)
    hit_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=_now())

    __table_args__ = (Index("ix_rate_limit_hits_bucket_hit_at", "bucket", "hit_at"),)
