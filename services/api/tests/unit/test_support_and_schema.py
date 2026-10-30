"""Guardas dos testes de integração e coerência entre o código e as migrações."""

from __future__ import annotations

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory

from tcc_api.schema import EXPECTED_REVISION
from tests.support import API_ROOT, UnsafeTestDatabaseError, require_test_anvil, require_test_database

SAFE = "postgresql+psycopg://postgres:x@127.0.0.1:55432/tcc_api_test"


def test_expected_revision_is_the_migration_head() -> None:
    script = ScriptDirectory.from_config(Config(str(API_ROOT / "alembic.ini")))
    assert script.get_heads() == [EXPECTED_REVISION]


def test_a_safe_url_is_accepted() -> None:
    assert require_test_database(SAFE).database == "tcc_api_test"


@pytest.mark.parametrize(
    ("raw", "message"),
    [
        (None, "TEST_DATABASE_URL não definida"),
        ("", "TEST_DATABASE_URL não definida"),
        ("postgresql://postgres:x@127.0.0.1/tcc_api_test", "driver postgresql\\+psycopg"),
        ("postgresql+psycopg://postgres:x@127.0.0.1/tcc", "terminar em _test"),
        ("postgresql+psycopg://postgres:x@db.exemplo.test/tcc_api_test", "máquina local"),
    ],
)
def test_unsafe_urls_are_refused(raw: str | None, message: str) -> None:
    with pytest.raises(UnsafeTestDatabaseError, match=message):
        require_test_database(raw)


def test_the_development_node_port_is_refused() -> None:
    with pytest.raises(UnsafeTestDatabaseError, match="8545"):
        require_test_anvil("http://127.0.0.1:8545")
    assert require_test_anvil("http://127.0.0.1:18545") == "http://127.0.0.1:18545"
    with pytest.raises(UnsafeTestDatabaseError, match="não definida"):
        require_test_anvil(None)
