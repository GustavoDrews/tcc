"""Apoio dos testes: guarda do banco de teste e execução do Alembic.

As suítes de integração NUNCA usam API_DATABASE_URL: o banco vem de TEST_DATABASE_URL (sem valor padrão), precisa
terminar em `_test` e ficar em máquina local. Assim um teste não encosta em dados reais.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy.engine import URL, make_url

API_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = API_ROOT.parents[1]
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}


class UnsafeTestDatabaseError(RuntimeError):
    pass


def require_test_database(raw_url: str | None) -> URL:
    """Valida a URL de teste ou levanta `UnsafeTestDatabaseError` explicando o motivo."""
    if not raw_url:
        raise UnsafeTestDatabaseError(
            "TEST_DATABASE_URL não definida. Suba um PostgreSQL efêmero "
            "(ex.: docker run --rm postgres:18 em porta alta) e exporte a URL de um banco cujo nome termine em _test."
        )
    url = make_url(raw_url)
    if url.drivername != "postgresql+psycopg":
        raise UnsafeTestDatabaseError("TEST_DATABASE_URL deve usar o driver postgresql+psycopg.")
    if not url.database or not url.database.endswith("_test"):
        raise UnsafeTestDatabaseError("O nome do banco de teste deve terminar em _test.")
    if url.host not in LOCAL_HOSTS:
        raise UnsafeTestDatabaseError("O banco de teste precisa estar na máquina local (127.0.0.1/localhost).")
    return url


def require_test_anvil(raw_url: str | None) -> str:
    """Anvil efêmero obrigatório e nunca a porta 8545 (a do nó de desenvolvimento)."""
    if not raw_url:
        raise UnsafeTestDatabaseError(
            "TEST_ANVIL_RPC_URL não definida (use um Anvil efêmero, ex.: anvil --port 18545)."
        )
    url = make_url(raw_url.replace("http://", "x://", 1).replace("https://", "x://", 1))
    if url.port == 8545:
        raise UnsafeTestDatabaseError("A porta 8545 é do nó de desenvolvimento: use um Anvil efêmero em outra porta.")
    return raw_url


@contextmanager
def _environ(**values: str) -> Iterator[None]:
    previous = {key: os.environ.get(key) for key in values}
    os.environ.update(values)
    try:
        yield
    finally:
        for key, old in previous.items():
            if old is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = old


def run_alembic(action: str, *args: str, admin_url: str, app_role: str) -> None:
    """Executa um comando do Alembic (upgrade, downgrade, check) como o papel dono do esquema."""
    config = Config(str(API_ROOT / "alembic.ini"))
    with _environ(API_MIGRATOR_DATABASE_URL=admin_url, API_APP_ROLE=app_role):
        getattr(command, action)(config, *args)
