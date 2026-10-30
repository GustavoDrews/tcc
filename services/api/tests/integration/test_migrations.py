"""Migração inicial: esquema, ida e volta, ausência de divergência com os modelos, trilha append-only e privilégios."""

from __future__ import annotations

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import DBAPIError, ProgrammingError

from tests.integration.conftest import APP_ROLE, Database
from tests.support import run_alembic

TABLES = {"users", "sessions", "wallets", "chain_operations", "audit_events", "rate_limit_hits"}


def _tables(url: str) -> set[str]:
    engine = create_engine(url)
    with engine.connect() as connection:
        rows = connection.execute(
            text("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
        ).scalars()
        names = set(rows) - {"alembic_version"}
    engine.dispose()
    return names


def test_upgrade_creates_the_six_tables(database: Database) -> None:
    assert _tables(database.admin_url) == TABLES


def test_models_and_migration_have_no_drift(database: Database) -> None:
    # `alembic check` falha se os modelos divergirem do que a migração criou.
    run_alembic("check", admin_url=database.admin_url, app_role=APP_ROLE)


def test_downgrade_then_upgrade_round_trip(database: Database) -> None:
    run_alembic("downgrade", "base", admin_url=database.admin_url, app_role=APP_ROLE)
    assert _tables(database.admin_url) == set()
    run_alembic("upgrade", "head", admin_url=database.admin_url, app_role=APP_ROLE)
    assert _tables(database.admin_url) == TABLES


def test_upgrade_requires_the_application_role(database: Database) -> None:
    run_alembic("downgrade", "base", admin_url=database.admin_url, app_role=APP_ROLE)
    with pytest.raises(RuntimeError, match="não existe"):
        run_alembic("upgrade", "head", admin_url=database.admin_url, app_role="papel_inexistente")


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE audit_events SET event_type = 'x'",
        "DELETE FROM audit_events",
        "TRUNCATE audit_events",
    ],
)
def test_audit_events_are_append_only_even_for_the_owner(database: Database, statement: str) -> None:
    engine = create_engine(database.admin_url)
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO audit_events (event_type, outcome) VALUES ('teste', 'success')"))
    with pytest.raises(DBAPIError, match="append-only"), engine.begin() as connection:
        connection.execute(text(statement))
    engine.dispose()


def test_application_role_cannot_rewrite_or_drop_anything(database: Database) -> None:
    engine = create_engine(database.app_url)
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO audit_events (event_type, outcome) VALUES ('teste', 'success')"))
        assert connection.execute(text("SELECT count(*) FROM audit_events")).scalar_one() == 1
    for statement in (
        "UPDATE audit_events SET event_type = 'x'",
        "DELETE FROM audit_events",
        "TRUNCATE audit_events",
        "DROP TABLE audit_events",
        "ALTER TABLE audit_events DISABLE TRIGGER USER",
        "DELETE FROM users",
        "DELETE FROM chain_operations",
    ):
        with pytest.raises(ProgrammingError, match=r"permission denied|must be owner"), engine.begin() as connection:
            connection.execute(text(statement))
    engine.dispose()


def test_application_role_is_not_privileged(database: Database) -> None:
    engine = create_engine(database.app_url)
    with engine.connect() as connection:
        flags = connection.execute(
            text("SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user")
        ).one()
    engine.dispose()
    assert tuple(flags) == (False, False, False)


@pytest.mark.parametrize(
    "statement",
    [
        # nome de usuário em maiúsculas ou curto demais
        "INSERT INTO users (username, display_name, role, password_hash) VALUES ('Admin', 'x', 'admin', 'h')",
        "INSERT INTO users (username, display_name, role, password_hash) VALUES ('ab', 'x', 'admin', 'h')",
        # papel inexistente
        "INSERT INTO users (username, display_name, role, password_hash) VALUES ('alice', 'x', 'root', 'h')",
        # desativado sem data de desativação
        "INSERT INTO users (username, display_name, role, password_hash, is_active) "
        "VALUES ('alice', 'x', 'admin', 'h', false)",
        # endereço de carteira inválido
        "INSERT INTO wallets (address, label, created_by) SELECT '0x123', 'x', id FROM users",
    ],
)
def test_constraints_reject_invalid_rows(database: Database, statement: str) -> None:
    engine = create_engine(database.admin_url)
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO users (username, display_name, role, password_hash) VALUES ('base', 'Base', 'admin', 'h')"
            )
        )
    with pytest.raises(DBAPIError), engine.begin() as connection:
        connection.execute(text(statement))
    engine.dispose()


def test_operation_needs_a_hash_once_sent(database: Database) -> None:
    engine = create_engine(database.admin_url)
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO users (username, display_name, role, password_hash) VALUES ('base', 'Base', 'admin', 'h')"
            )
        )
    insert = (
        "INSERT INTO chain_operations (kind, state, requested_by, idempotency_key, request_hash, chain_epoch) "
        "SELECT 'register_meter', :state, id, :key, decode(repeat('00', 32), 'hex'), 'epoca' FROM users"
    )
    with engine.begin() as connection:
        connection.execute(text(insert), {"state": "pending", "key": "k1"})
    with pytest.raises(DBAPIError, match="tx_hash_when_sent"), engine.begin() as connection:
        connection.execute(text(insert), {"state": "submitted", "key": "k2"})
    engine.dispose()
