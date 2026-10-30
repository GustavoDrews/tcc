"""Bootstrap do primeiro administrador: uma vez só, sem eco da senha, sem corrida."""

from __future__ import annotations

import threading

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from tcc_api import cli
from tcc_api.cli import BootstrapError, bootstrap_admin
from tcc_api.config import get_settings
from tcc_api.models import Role
from tcc_api.security.passwords import PasswordHasher
from tests.integration.conftest import REGISTRY_ADDRESS, Database
from tests.integration.helpers import execute, rows

PASSWORD = "senha-do-primeiro-admin-1"


@pytest.fixture
def hasher() -> PasswordHasher:
    return PasswordHasher(time_cost=1, memory_kib=8, parallelism=1)


def _session(database: Database) -> Session:
    return Session(create_engine(database.app_url))  # o papel de aplicação, como em produção


def _bootstrap(
    database: Database, hasher: PasswordHasher, username: str = "root.admin", password: str = PASSWORD
) -> None:
    from datetime import UTC, datetime

    with _session(database) as db:
        bootstrap_admin(
            db, username=username, display_name="Admin", password=password, hasher=hasher, now=datetime.now(UTC)
        )


def test_the_first_admin_is_created_and_a_second_attempt_is_refused(database: Database, hasher: PasswordHasher) -> None:
    _bootstrap(database, hasher)
    stored = rows(database, "SELECT username, role, must_change_password, password_hash FROM users")
    assert len(stored) == 1
    assert (stored[0].username, stored[0].role, stored[0].must_change_password) == ("root.admin", "admin", False)
    assert stored[0].password_hash.startswith("$argon2id$")
    assert PASSWORD not in stored[0].password_hash

    with pytest.raises(BootstrapError, match="já foi concluída"):
        _bootstrap(database, hasher, username="outro.admin")
    assert rows(database, "SELECT count(*) AS n FROM users")[0].n == 1


def test_an_existing_deactivated_admin_still_blocks_a_new_bootstrap(
    database: Database, hasher: PasswordHasher, make_user: object
) -> None:
    make_user(role=Role.ADMIN, is_active=False)  # type: ignore[operator]
    with pytest.raises(BootstrapError, match="já foi concluída"):
        _bootstrap(database, hasher)


def test_a_non_admin_user_does_not_count_as_initialized(
    database: Database, hasher: PasswordHasher, make_user: object
) -> None:
    make_user(role=Role.EMPLOYEE)  # type: ignore[operator]
    _bootstrap(database, hasher)
    assert rows(database, "SELECT count(*) AS n FROM users WHERE role = 'admin'")[0].n == 1


@pytest.mark.parametrize(
    ("username", "password", "message"),
    [
        ("A", PASSWORD, "Nome de usuário inválido"),
        ("com espaço", PASSWORD, "Nome de usuário inválido"),
        ("root.admin", "curta", "pelo menos 12"),
        ("root.admin", "root.admin-tem-o-nome", "nome de usuário"),
    ],
)
def test_invalid_input_creates_nothing(
    database: Database, hasher: PasswordHasher, username: str, password: str, message: str
) -> None:
    with pytest.raises(BootstrapError, match=message):
        _bootstrap(database, hasher, username=username, password=password)
    assert rows(database, "SELECT count(*) AS n FROM users")[0].n == 0


def test_two_simultaneous_bootstraps_create_exactly_one_admin(database: Database, hasher: PasswordHasher) -> None:
    outcomes: list[str] = []

    def attempt(name: str) -> None:
        try:
            _bootstrap(database, hasher, username=name)
            outcomes.append("ok")
        except BootstrapError:
            outcomes.append("refused")

    threads = [threading.Thread(target=attempt, args=(f"admin.{index}",)) for index in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(outcomes) == ["ok", "refused", "refused", "refused"]
    assert rows(database, "SELECT count(*) AS n FROM users WHERE role = 'admin'")[0].n == 1


def test_the_creation_is_audited_without_the_password(database: Database, hasher: PasswordHasher) -> None:
    _bootstrap(database, hasher)
    events = rows(database, "SELECT event_type, outcome, details, target_type FROM audit_events")
    assert [(event.event_type, event.outcome, event.target_type) for event in events] == [
        ("bootstrap.admin_created", "success", "user")
    ]
    assert PASSWORD not in str(events[0].details)


def _cli_environment(monkeypatch: pytest.MonkeyPatch, database: Database) -> None:
    monkeypatch.setenv("API_ENVIRONMENT", "test")
    monkeypatch.setenv("API_DATABASE_URL", database.app_url)
    monkeypatch.setenv("API_RPC_URL", "http://127.0.0.1:1")
    monkeypatch.setenv("API_ENERGY_REGISTRY_ADDRESS", REGISTRY_ADDRESS)
    monkeypatch.setenv("API_ARGON2_TIME_COST", "1")
    monkeypatch.setenv("API_ARGON2_MEMORY_KIB", "8")
    monkeypatch.setenv("API_ARGON2_PARALLELISM", "1")
    get_settings.cache_clear()


def test_the_command_never_prints_the_password(
    database: Database, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _cli_environment(monkeypatch, database)
    answers = iter([PASSWORD, PASSWORD])
    assert cli.main(["bootstrap-admin", "--username", "root.admin"], ask_password=lambda _prompt: next(answers)) == 0
    captured = capsys.readouterr()
    assert "Administrador criado: root.admin" in captured.out
    assert PASSWORD not in captured.out + captured.err
    get_settings.cache_clear()


def test_mismatched_confirmation_creates_nothing(
    database: Database, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _cli_environment(monkeypatch, database)
    answers = iter([PASSWORD, PASSWORD + "x"])
    assert cli.main(["bootstrap-admin", "--username", "root.admin"], ask_password=lambda _prompt: next(answers)) == 2
    assert PASSWORD not in capsys.readouterr().err
    assert rows(database, "SELECT count(*) AS n FROM users")[0].n == 0
    get_settings.cache_clear()


def test_the_command_refuses_to_run_without_a_terminal(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr("sys.stdin.isatty", lambda: False)
    assert cli.main(["bootstrap-admin", "--username", "root.admin"]) == 2
    assert "terminal interativo" in capsys.readouterr().err


def test_a_second_run_of_the_command_exits_with_an_error(
    database: Database, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], hasher: PasswordHasher
) -> None:
    _bootstrap(database, hasher)
    _cli_environment(monkeypatch, database)
    answers = iter([PASSWORD, PASSWORD])
    assert cli.main(["bootstrap-admin", "--username", "outro.admin"], ask_password=lambda _prompt: next(answers)) == 1
    assert "já foi concluída" in capsys.readouterr().err
    execute(database, "SELECT 1")
    get_settings.cache_clear()
