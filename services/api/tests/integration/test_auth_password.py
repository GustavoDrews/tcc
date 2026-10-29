"""Troca da própria senha: verificação, política, revogação das outras sessões e limite."""

from __future__ import annotations

import json
from collections.abc import Callable

from fastapi.testclient import TestClient

from tests.integration.conftest import Account, Database
from tests.integration.helpers import csrf_headers, login, rows

MakeUser = Callable[..., Account]
CHANGE = "/api/v1/auth/change-password"
NEW_PASSWORD = "outra-senha-bem-longa-9"


def _second_session(client: TestClient, account: Account) -> TestClient:
    other = TestClient(client.app, base_url="http://testserver", headers={"Origin": "http://testserver"})
    login(other, account)
    return other


def test_changing_the_password_replaces_it_and_drops_the_other_sessions(
    client: TestClient, make_user: MakeUser, database: Database
) -> None:
    account = make_user()
    session = login(client, account)
    other = _second_session(client, account)

    response = client.post(
        CHANGE,
        json={"currentPassword": account.password, "newPassword": NEW_PASSWORD},
        headers=csrf_headers(session),
    )
    assert response.status_code == 204

    assert client.get("/api/v1/auth/me").status_code == 200  # a sessão atual continua
    assert other.get("/api/v1/auth/me").status_code == 401  # as outras caem
    fresh = TestClient(client.app, base_url="http://testserver", headers={"Origin": "http://testserver"})
    assert (
        fresh.post("/api/v1/auth/login", json={"username": account.username, "password": account.password}).status_code
        == 401
    )
    assert (
        fresh.post("/api/v1/auth/login", json={"username": account.username, "password": NEW_PASSWORD}).status_code
        == 200
    )

    event = rows(database, "SELECT details FROM audit_events WHERE event_type = 'auth.password.changed'")[0]
    assert event.details == {"sessions_revoked": 1}


def test_the_provisional_password_flag_is_cleared(client: TestClient, make_user: MakeUser) -> None:
    account = make_user(must_change_password=True)
    session = login(client, account)
    assert session["user"]["mustChangePassword"] is True
    client.post(
        CHANGE, json={"currentPassword": account.password, "newPassword": NEW_PASSWORD}, headers=csrf_headers(session)
    )
    assert client.get("/api/v1/auth/me").json()["user"]["mustChangePassword"] is False


def test_a_wrong_current_password_is_refused_and_audited(
    client: TestClient, make_user: MakeUser, database: Database
) -> None:
    account = make_user()
    session = login(client, account)
    response = client.post(
        CHANGE,
        json={"currentPassword": "nao-e-esta-senha-1", "newPassword": NEW_PASSWORD},
        headers=csrf_headers(session),
    )
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "invalid_current_password"
    assert client.get("/api/v1/auth/me").status_code == 200  # não derruba a sessão
    failed = rows(database, "SELECT outcome FROM audit_events WHERE event_type = 'auth.password.change_failed'")
    assert [row.outcome for row in failed] == ["failure"]


def test_guessing_the_current_password_with_a_session_is_limited(client: TestClient, make_user: MakeUser) -> None:
    account = make_user()
    session = login(client, account)
    for _ in range(5):
        assert (
            client.post(
                CHANGE,
                json={"currentPassword": "chute-errado-123", "newPassword": NEW_PASSWORD},
                headers=csrf_headers(session),
            ).status_code
            == 403
        )
    blocked = client.post(
        CHANGE, json={"currentPassword": account.password, "newPassword": NEW_PASSWORD}, headers=csrf_headers(session)
    )
    assert blocked.status_code == 429


def test_weak_new_passwords_are_refused_with_a_reason(client: TestClient, make_user: MakeUser) -> None:
    account = make_user(username="carla.souza")
    session = login(client, account)
    cases = {
        "curta": "pelo menos 12",
        "carla.souza-tem-12": "nome de usuário",
        account.password: "diferente da atual",
    }
    for new_password, fragment in cases.items():
        response = client.post(
            CHANGE,
            json={"currentPassword": account.password, "newPassword": new_password},
            headers=csrf_headers(session),
        )
        assert response.status_code == 422, new_password
        assert response.json()["error"]["code"] == "weak_password"
        assert fragment in response.json()["error"]["message"]
        assert new_password not in json.dumps(response.json())
    # a senha antiga segue valendo
    fresh = TestClient(client.app, base_url="http://testserver", headers={"Origin": "http://testserver"})
    assert (
        fresh.post("/api/v1/auth/login", json={"username": account.username, "password": account.password}).status_code
        == 200
    )


def test_changing_the_password_needs_csrf_and_a_session(client: TestClient, make_user: MakeUser) -> None:
    account = make_user()
    body = {"currentPassword": account.password, "newPassword": NEW_PASSWORD}
    assert client.post(CHANGE, json=body).status_code == 401
    login(client, account)
    assert client.post(CHANGE, json=body).status_code == 403  # sem X-CSRF-Token
