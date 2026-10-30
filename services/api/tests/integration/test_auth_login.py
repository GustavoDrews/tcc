"""Login: cookie, anti-enumeração, limite de tentativas, Origin, rehash e auditoria."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from tcc_api.config import Settings
from tcc_api.main import create_app
from tcc_api.models import Role
from tcc_api.security.passwords import PasswordHasher
from tests.integration.conftest import ORIGIN, Account, Database, FakeClock
from tests.integration.helpers import execute, rows

MakeUser = Callable[..., Account]
LOGIN = "/api/v1/auth/login"


def _strip_request_id(body: dict[str, object]) -> dict[str, object]:
    error = dict(body["error"])  # type: ignore[call-overload]
    error.pop("requestId", None)
    return {"error": error}


def test_login_sets_an_http_only_strict_cookie_and_returns_permissions(client: TestClient, make_user: MakeUser) -> None:
    account = make_user(role=Role.EMPLOYEE)
    response = client.post(LOGIN, json={"username": account.username, "password": account.password})

    assert response.status_code == 200
    body = response.json()
    assert body["user"] == {
        "id": str(account.id),
        "username": account.username,
        "displayName": f"Usuário {account.username}",
        "role": "employee",
        "mustChangePassword": False,
    }
    assert "meters.register" in body["permissions"]
    assert "users.manage" not in body["permissions"]
    assert body["csrfToken"]
    assert account.password not in response.text
    assert "passwordHash" not in response.text
    assert "$argon2" not in response.text

    cookie = response.headers["set-cookie"].lower()
    assert cookie.startswith("session=")
    assert "httponly" in cookie
    assert "samesite=strict" in cookie
    assert "path=/" in cookie
    assert "domain=" not in cookie
    assert response.headers["cache-control"] == "no-store"


def test_production_cookie_is_secure_host_bound_and_prefixed(
    database: Database, make_user: MakeUser, hasher: PasswordHasher, tmp_path: Path
) -> None:
    key_file = tmp_path / "relayer_key"
    key_file.write_text("0x" + "ab" * 32)
    account = make_user(role=Role.ADMIN)
    settings = Settings(
        environment="production",
        database_url=database.app_url,  # type: ignore[arg-type]
        rpc_url="http://rpc-gateway:8080",
        energy_registry_address="0x5FbDB2315678afecb367f032d93F642f64180aa3",
        relayer_private_key_file=key_file,
        allowed_origins="https://distribuidora.exemplo.test",
        argon2_time_cost=1,
        argon2_memory_kib=8,
        argon2_parallelism=1,
    )
    app = create_app(settings)
    with TestClient(
        app, base_url="https://distribuidora.exemplo.test", headers={"Origin": "https://distribuidora.exemplo.test"}
    ) as prod:
        response = prod.post(LOGIN, json={"username": account.username, "password": account.password})
    assert response.status_code == 200
    cookie = response.headers["set-cookie"]
    assert cookie.startswith("__Host-session=")
    lowered = cookie.lower()
    assert "secure" in lowered
    assert "httponly" in lowered
    assert "samesite=strict" in lowered
    assert "path=/" in lowered
    assert "domain=" not in lowered


def test_only_the_hash_of_the_session_token_is_stored(
    client: TestClient, make_user: MakeUser, database: Database
) -> None:
    account = make_user()
    response = client.post(LOGIN, json={"username": account.username, "password": account.password})
    token = client.cookies.get("session")
    assert token
    assert response.status_code == 200

    stored = rows(database, "SELECT token_hash, ip, user_agent FROM sessions WHERE user_id = :id", id=account.id)
    assert len(stored) == 1
    assert bytes(stored[0].token_hash) == hashlib.sha256(token.encode()).digest()
    assert token.encode() not in bytes(stored[0].token_hash)


def test_wrong_password_and_unknown_user_look_the_same(client: TestClient, make_user: MakeUser) -> None:
    account = make_user()
    wrong = client.post(LOGIN, json={"username": account.username, "password": "senha-errada-123456"})
    ghost = client.post(LOGIN, json={"username": "ninguem-por-aqui", "password": "senha-errada-123456"})

    assert wrong.status_code == ghost.status_code == 401
    assert _strip_request_id(wrong.json()) == _strip_request_id(ghost.json())
    assert wrong.json()["error"]["code"] == "invalid_credentials"
    assert "set-cookie" not in wrong.headers
    assert "set-cookie" not in ghost.headers


def test_a_deactivated_user_gets_the_same_generic_error(client: TestClient, make_user: MakeUser) -> None:
    account = make_user(is_active=False)
    response = client.post(LOGIN, json={"username": account.username, "password": account.password})
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "invalid_credentials"


def test_username_is_case_and_space_insensitive(client: TestClient, make_user: MakeUser) -> None:
    account = make_user(username="maria.silva")
    response = client.post(LOGIN, json={"username": "  Maria.Silva ", "password": account.password})
    assert response.status_code == 200


def test_login_requires_the_exact_origin(bare_client: TestClient, make_user: MakeUser) -> None:
    account = make_user()
    payload = {"username": account.username, "password": account.password}
    missing = bare_client.post(LOGIN, json=payload)
    other = bare_client.post(LOGIN, json=payload, headers={"Origin": "http://evil.example"})
    cross_site = bare_client.post(LOGIN, json=payload, headers={"Origin": ORIGIN, "Sec-Fetch-Site": "cross-site"})
    same_origin = bare_client.post(LOGIN, json=payload, headers={"Origin": ORIGIN, "Sec-Fetch-Site": "same-origin"})

    assert (missing.status_code, missing.json()["error"]["code"]) == (403, "origin_required")
    assert (other.status_code, other.json()["error"]["code"]) == (403, "origin_not_allowed")
    assert (cross_site.status_code, cross_site.json()["error"]["code"]) == (403, "origin_not_allowed")
    assert same_origin.status_code == 200


def test_attempts_are_limited_even_when_the_password_is_then_correct(
    client: TestClient, make_user: MakeUser, clock: FakeClock
) -> None:
    account = make_user()
    for _ in range(5):
        assert (
            client.post(LOGIN, json={"username": account.username, "password": "errada-errada-12"}).status_code == 401
        )

    blocked = client.post(LOGIN, json={"username": account.username, "password": account.password})
    assert blocked.status_code == 429
    assert blocked.json()["error"]["code"] == "too_many_attempts"
    assert blocked.headers["retry-after"] == str(15 * 60)

    clock.advance(minutes=16)  # a janela passou
    assert client.post(LOGIN, json={"username": account.username, "password": account.password}).status_code == 200


def test_unknown_users_are_limited_exactly_like_real_ones(client: TestClient) -> None:
    for _ in range(5):
        assert client.post(LOGIN, json={"username": "fantasma", "password": "errada-errada-12"}).status_code == 401
    response = client.post(LOGIN, json={"username": "fantasma", "password": "errada-errada-12"})
    assert response.status_code == 429
    assert response.json()["error"]["code"] == "too_many_attempts"


def test_one_ip_cannot_try_unlimited_usernames(database: Database, make_user: MakeUser, clock: FakeClock) -> None:
    settings = Settings(
        environment="test",
        database_url=database.app_url,  # type: ignore[arg-type]
        rpc_url="http://127.0.0.1:1",
        energy_registry_address="0x5FbDB2315678afecb367f032d93F642f64180aa3",
        allowed_origins=ORIGIN,
        cookie_secure=False,
        login_ip_max_failures=4,
        argon2_time_cost=1,
        argon2_memory_kib=8,
        argon2_parallelism=1,
    )
    app = create_app(settings)
    app.state.clock = clock
    real = make_user()
    with TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as client:
        for index in range(4):
            assert (
                client.post(LOGIN, json={"username": f"alvo-{index}", "password": "errada-errada-12"}).status_code
                == 401
            )
        # O IP estourou o limite: até o usuário real, com a senha certa, espera a janela passar.
        assert client.post(LOGIN, json={"username": real.username, "password": real.password}).status_code == 429


def test_a_stale_hash_is_upgraded_on_login(database: Database, make_user: MakeUser, clock: FakeClock) -> None:
    weak = PasswordHasher(time_cost=1, memory_kib=8, parallelism=1)
    account = make_user(password_hash=weak.hash("senha-de-teste-1234"))
    settings = Settings(
        environment="test",
        database_url=database.app_url,  # type: ignore[arg-type]
        rpc_url="http://127.0.0.1:1",
        energy_registry_address="0x5FbDB2315678afecb367f032d93F642f64180aa3",
        allowed_origins=ORIGIN,
        cookie_secure=False,
        argon2_time_cost=2,
        argon2_memory_kib=16,
        argon2_parallelism=1,
    )
    app = create_app(settings)
    app.state.clock = clock
    with TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as client:
        assert client.post(LOGIN, json={"username": account.username, "password": account.password}).status_code == 200
    stored = rows(database, "SELECT password_hash FROM users WHERE id = :id", id=account.id)[0].password_hash
    assert "m=16,t=2" in stored


def test_validation_errors_never_echo_the_password(client: TestClient) -> None:
    secret = "S" * 300
    response = client.post(LOGIN, json={"username": "alguem", "password": secret})
    assert response.status_code == 422
    assert secret not in response.text
    assert response.json()["error"]["code"] == "validation_error"
    assert "input" not in json.dumps(response.json())


def test_unexpected_fields_are_rejected(client: TestClient, make_user: MakeUser) -> None:
    account = make_user()
    response = client.post(LOGIN, json={"username": account.username, "password": account.password, "role": "admin"})
    assert response.status_code == 422


def test_login_events_are_audited_without_secrets(client: TestClient, make_user: MakeUser, database: Database) -> None:
    account = make_user()
    client.post(LOGIN, json={"username": account.username, "password": "errada-errada-12"})
    client.post(LOGIN, json={"username": "fantasma", "password": "errada-errada-12"})
    client.post(LOGIN, json={"username": account.username, "password": account.password})

    events = rows(database, "SELECT event_type, outcome, actor_user_id, ip, details FROM audit_events ORDER BY id")
    assert [(event.event_type, event.outcome) for event in events] == [
        ("auth.login.failure", "failure"),
        ("auth.login.failure", "failure"),
        ("auth.login.success", "success"),
    ]
    assert events[0].actor_user_id == account.id
    assert events[1].actor_user_id is None
    assert "username_hash" in events[1].details  # nome de usuário só como hash
    dump = json.dumps([dict(event._mapping) for event in events], default=str)
    for secret in (account.password, "errada-errada-12", "fantasma", "$argon2"):
        assert secret not in dump


def test_a_blocked_login_is_audited(client: TestClient, database: Database) -> None:
    for _ in range(6):
        client.post(LOGIN, json={"username": "fantasma", "password": "errada-errada-12"})
    blocked = rows(database, "SELECT outcome FROM audit_events WHERE event_type = 'auth.login.blocked'")
    assert [row.outcome for row in blocked] == ["denied"]


def test_failed_login_is_recorded_even_though_the_request_fails(client: TestClient, database: Database) -> None:
    client.post(LOGIN, json={"username": "fantasma", "password": "errada-errada-12"})
    assert rows(database, "SELECT count(*) AS n FROM rate_limit_hits")[0].n == 2  # par usuário+IP e IP
    execute(database, "DELETE FROM rate_limit_hits")


@pytest.mark.parametrize("path", ["/api/v1/auth/login"])
def test_login_responses_are_never_cached(client: TestClient, path: str) -> None:
    assert client.post(path, json={"username": "x", "password": "y"}).headers["cache-control"] == "no-store"
