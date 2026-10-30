"""Esquema inicial: usuários, sessões, carteiras de operador, operações on-chain, auditoria e limite de login.

Impacto: cria 6 tabelas, um gatilho que torna `audit_events` append-only (UPDATE, DELETE e TRUNCATE) e concede ao
papel de aplicação (`API_APP_ROLE`, padrão `tcc_app`) só o necessário: sem DELETE em usuários, sessões, carteiras
e operações; só INSERT e SELECT na auditoria. O papel precisa existir antes de migrar.
Reversão: `alembic downgrade base` apaga as 6 tabelas (e os dados). Faça backup antes.

Revisão: 0001
Anterior: nenhuma
"""

from __future__ import annotations

import os
import re

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

_ROLE_PATTERN = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")


def _app_role() -> str:
    role = os.environ.get("API_APP_ROLE", "tcc_app")
    if not _ROLE_PATTERN.match(role):
        raise RuntimeError("API_APP_ROLE inválido: use letras minúsculas, dígitos e sublinhado.")
    exists = op.get_bind().execute(sa.text("SELECT 1 FROM pg_roles WHERE rolname = :role"), {"role": role}).scalar()
    if not exists:
        raise RuntimeError(
            f"O papel de aplicação {role!r} não existe: crie-o antes de migrar (docs/banco-de-dados.md)."
        )
    return role


def _timestamptz(name: str, *, nullable: bool = False, default_now: bool = False) -> sa.Column[object]:
    return sa.Column(
        name,
        sa.DateTime(timezone=True),
        nullable=nullable,
        server_default=sa.text("now()") if default_now else None,
    )


def _uuid_pk() -> sa.Column[object]:
    return sa.Column("id", sa.Uuid(), nullable=False, server_default=sa.text("gen_random_uuid()"))


def upgrade() -> None:
    role = _app_role()
    op.create_table(
        "users",
        _uuid_pk(),
        sa.Column("username", sa.String(64), nullable=False),
        sa.Column("display_name", sa.String(120), nullable=False),
        sa.Column("role", sa.String(40), nullable=False),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column("must_change_password", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        _timestamptz("password_changed_at", default_now=True),
        _timestamptz("last_login_at", nullable=True),
        _timestamptz("created_at", default_now=True),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        _timestamptz("deactivated_at", nullable=True),
        sa.Column("deactivated_by", sa.Uuid(), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_users"),
        sa.UniqueConstraint("username", name="uq_users_username"),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], name="fk_users_created_by_users", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(
            ["deactivated_by"], ["users.id"], name="fk_users_deactivated_by_users", ondelete="RESTRICT"
        ),
        sa.CheckConstraint("role IN ('admin', 'manager', 'employee')", name="ck_users_user_role"),
        sa.CheckConstraint(r"username ~ '^[a-z0-9][a-z0-9._-]{2,63}$'", name="ck_users_username_format"),
        sa.CheckConstraint(
            "(is_active AND deactivated_at IS NULL) OR (NOT is_active AND deactivated_at IS NOT NULL)",
            name="ck_users_deactivation_consistent",
        ),
    )

    op.create_table(
        "sessions",
        _uuid_pk(),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.LargeBinary(), nullable=False),
        _timestamptz("created_at", default_now=True),
        _timestamptz("last_seen_at", default_now=True),
        _timestamptz("idle_expires_at"),
        _timestamptz("absolute_expires_at"),
        _timestamptz("revoked_at", nullable=True),
        sa.Column("revoked_reason", sa.String(40), nullable=True),
        sa.Column("ip", sa.String(45), nullable=True),
        sa.Column("user_agent", sa.String(256), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_sessions"),
        sa.UniqueConstraint("token_hash", name="uq_sessions_token_hash"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name="fk_sessions_user_id_users", ondelete="RESTRICT"),
        sa.CheckConstraint("octet_length(token_hash) = 32", name="ck_sessions_hash_length"),
    )
    op.create_index(
        "ix_sessions_active_by_user", "sessions", ["user_id"], postgresql_where=sa.text("revoked_at IS NULL")
    )

    op.create_table(
        "wallets",
        _uuid_pk(),
        sa.Column("address", sa.String(42), nullable=False),
        sa.Column("label", sa.String(120), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        _timestamptz("created_at", default_now=True),
        sa.PrimaryKeyConstraint("id", name="pk_wallets"),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], name="fk_wallets_created_by_users", ondelete="RESTRICT"),
        sa.CheckConstraint(
            "address ~ '^0x[0-9a-fA-F]{40}$' AND lower(address) <> '0x0000000000000000000000000000000000000000'",
            name="ck_wallets_address_format",
        ),
    )
    op.create_index("uq_wallets_address_lower", "wallets", [sa.text("lower(address)")], unique=True)

    op.create_table(
        "chain_operations",
        _uuid_pk(),
        sa.Column("kind", sa.String(40), nullable=False),
        sa.Column("state", sa.String(40), nullable=False, server_default="pending"),
        sa.Column("requested_by", sa.Uuid(), nullable=False),
        sa.Column("idempotency_key", sa.String(80), nullable=False),
        sa.Column("request_hash", sa.LargeBinary(), nullable=False),
        sa.Column("params", postgresql.JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("chain_epoch", sa.String(120), nullable=False),
        sa.Column("signer_address", sa.String(42), nullable=True),
        sa.Column("nonce", sa.BigInteger(), nullable=True),
        sa.Column("raw_transaction", sa.LargeBinary(), nullable=True),
        sa.Column("tx_hash", sa.String(66), nullable=True),
        sa.Column("block_number", sa.BigInteger(), nullable=True),
        sa.Column("result", postgresql.JSONB(), nullable=True),
        sa.Column("error_code", sa.String(60), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        _timestamptz("created_at", default_now=True),
        _timestamptz("updated_at", default_now=True),
        _timestamptz("confirmed_at", nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_chain_operations"),
        sa.UniqueConstraint("requested_by", "idempotency_key", name="uq_chain_operations_requested_by_idempotency_key"),
        sa.ForeignKeyConstraint(
            ["requested_by"], ["users.id"], name="fk_chain_operations_requested_by_users", ondelete="RESTRICT"
        ),
        sa.CheckConstraint(
            "kind IN ('register_meter', 'set_meter_customer', 'propose_meter_customer', 'apply_meter_customer_change', "
            "'cancel_meter_customer_change', 'activate_meter', 'deactivate_meter', 'set_meter_firmware_version', "
            "'clear_tamper', 'create_bill', 'cancel_bill', 'set_tariff', 'authorize_operator', 'revoke_operator')",
            name="ck_chain_operations_operation_kind",
        ),
        sa.CheckConstraint(
            "state IN ('pending', 'submitted', 'confirmed', 'failed', 'unknown')",
            name="ck_chain_operations_operation_state",
        ),
        sa.CheckConstraint(
            "tx_hash IS NULL OR tx_hash ~ '^0x[0-9a-f]{64}$'", name="ck_chain_operations_tx_hash_format"
        ),
        sa.CheckConstraint(
            "state NOT IN ('submitted', 'confirmed', 'unknown') OR tx_hash IS NOT NULL",
            name="ck_chain_operations_tx_hash_when_sent",
        ),
    )
    # Único entre as operações que não falharam: um novo pedido idêntico a uma tentativa perdida gera os MESMOS bytes
    # (a assinatura é determinística) e, portanto, o mesmo hash.
    op.create_index(
        "uq_chain_operations_tx_hash",
        "chain_operations",
        ["tx_hash"],
        unique=True,
        postgresql_where=sa.text("state <> 'failed'"),
    )
    op.create_index(
        "ix_chain_operations_requested_by_created_at", "chain_operations", ["requested_by", sa.text("created_at DESC")]
    )
    op.create_index(
        "ix_chain_operations_open",
        "chain_operations",
        ["state"],
        postgresql_where=sa.text("state IN ('pending', 'submitted', 'unknown')"),
    )

    op.create_table(
        "audit_events",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        _timestamptz("occurred_at", default_now=True),
        sa.Column("actor_user_id", sa.Uuid(), nullable=True),
        sa.Column("event_type", sa.String(60), nullable=False),
        sa.Column("outcome", sa.String(40), nullable=False),
        sa.Column("target_type", sa.String(40), nullable=True),
        sa.Column("target_id", sa.String(80), nullable=True),
        sa.Column("request_id", sa.String(64), nullable=True),
        sa.Column("ip", sa.String(45), nullable=True),
        sa.Column("user_agent", sa.String(256), nullable=True),
        sa.Column("details", postgresql.JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.PrimaryKeyConstraint("id", name="pk_audit_events"),
        sa.ForeignKeyConstraint(
            ["actor_user_id"], ["users.id"], name="fk_audit_events_actor_user_id_users", ondelete="RESTRICT"
        ),
        sa.CheckConstraint("outcome IN ('success', 'denied', 'failure')", name="ck_audit_events_audit_outcome"),
    )
    op.create_index("ix_audit_events_occurred_at", "audit_events", [sa.text("occurred_at DESC")])
    op.create_index(
        "ix_audit_events_event_type_occurred_at", "audit_events", ["event_type", sa.text("occurred_at DESC")]
    )
    op.create_index(
        "ix_audit_events_actor_user_id_occurred_at", "audit_events", ["actor_user_id", sa.text("occurred_at DESC")]
    )

    op.create_table(
        "rate_limit_hits",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("bucket", sa.String(80), nullable=False),
        _timestamptz("hit_at", default_now=True),
        sa.PrimaryKeyConstraint("id", name="pk_rate_limit_hits"),
    )
    op.create_index("ix_rate_limit_hits_bucket_hit_at", "rate_limit_hits", ["bucket", "hit_at"])

    # Trilha append-only: o gatilho vale até para o dono da tabela, e o papel de aplicação nem tem UPDATE/DELETE.
    op.execute(
        """
        CREATE FUNCTION audit_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'audit_events é append-only: % bloqueado', TG_OP
                USING ERRCODE = 'integrity_constraint_violation';
        END;
        $$
        """
    )
    op.execute(
        "CREATE TRIGGER audit_events_no_update_delete BEFORE UPDATE OR DELETE ON audit_events "
        "FOR EACH ROW EXECUTE FUNCTION audit_events_append_only()"
    )
    op.execute(
        "CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events "
        "FOR EACH STATEMENT EXECUTE FUNCTION audit_events_append_only()"
    )

    # Menor privilégio para o papel que a API usa em execução (o dono do esquema continua sendo o migrador).
    op.execute(f'GRANT USAGE ON SCHEMA public TO "{role}"')
    op.execute(f'GRANT SELECT, INSERT, UPDATE ON users, sessions, wallets, chain_operations TO "{role}"')
    op.execute(f'GRANT SELECT, INSERT ON audit_events TO "{role}"')
    op.execute(f'GRANT SELECT, INSERT, DELETE ON rate_limit_hits TO "{role}"')
    op.execute(f'GRANT SELECT ON alembic_version TO "{role}"')


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS audit_events_no_truncate ON audit_events")
    op.execute("DROP TRIGGER IF EXISTS audit_events_no_update_delete ON audit_events")
    op.execute("DROP FUNCTION IF EXISTS audit_events_append_only()")
    op.drop_table("rate_limit_hits")
    op.drop_table("audit_events")
    op.drop_table("chain_operations")
    op.drop_table("wallets")
    op.drop_table("sessions")
    op.drop_table("users")
