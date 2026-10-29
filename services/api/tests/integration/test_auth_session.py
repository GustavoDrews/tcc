"""Sessão: /me, expiração ociosa e absoluta, revogação, desativação, logout e CSRF."""

from __future__ import annotations

from collections.abc import Callable

from fastapi.testclient import TestClient

from tcc_api.models import Role
from tests.integration.conftest import Account, Database, FakeClock
from tests.integration.helpers import csrf_headers, execute, login, rows

MakeUser = Callable[..., Account]
ME = "/api/v1/auth/me"
LOGOUT = "/api/v1/auth/logout"


def test_me_needs_a_session(client: TestClient) -> None:
    response = client.get(ME)
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthenticated"


def test_me_returns_profile_permissions_and_a_stable_csrf_token(client: TestClient, make_user: MakeUser) -> None:
    account = make_user(role=Role.MANAGER)
    session = login(client, account)
    me = client.get(ME).json()
    assert me["user"]["username"] == account.username
    assert me["user"]["role"] == "manager"
    assert "bills.cancel" in me["permissions"]
    assert "users.manage" not in me["permissions"]
    assert me["csrfToken"] == session["csrfToken"]  # recalculado do cookie, igual ao do login
    assert me["permissions"] == sorted(me["permissions"])


def test_a_garbage_cookie_is_not_a_session(client: TestClient) -> None:
    client.cookies.set("session", "valor-inventado")
    assert client.get(ME).status_code == 401


def test_each_login_gets_its_own_session_and_csrf_token(
    client: TestClient, bare_client: TestClient, make_user: MakeUser
) -> None:
    account = make_user()
    first = login(client, account)
    second_client = TestClient(client.app, base_url="http://testserver", headers={"Origin": "http://testserver"})
    second = login(second_client, account)
    assert first["csrfToken"] != second["csrfToken"]
    assert client.get(ME).status_code == 200
    assert second_client.get(ME).status_code == 200


def test_an_idle_session_expires(client: TestClient, make_user: MakeUser, clock: FakeClock) -> None:
    login(client, make_user())
    clock.advance(minutes=29)
    assert client.get(ME).status_code == 200
    clock.advance(minutes=31)
    assert client.get(ME).status_code == 401


def test_activity_keeps_the_session_alive_but_the_absolute_lifetime_still_wins(
    client: TestClient, make_user: MakeUser, clock: FakeClock
) -> None:
    login(client, make_user())
    for _ in range(23):  # 23 x 20 min = 7 h 40 min de uso contínuo: o prazo ocioso desliza sempre
        clock.advance(minutes=20)
        assert client.get(ME).status_code == 200
    clock.advance(minutes=15)  # 7 h 55 min
    assert client.get(ME).status_code == 200
    clock.advance(minutes=10)  # 8 h 05 min: o último acesso foi há 10 min (dentro do ocioso), mas passou das 8 h
    assert client.get(ME).status_code == 401


def test_logout_revokes_the_session_and_clears_the_cookie(
    client: TestClient, make_user: MakeUser, database: Database
) -> None:
    account = make_user()
    session = login(client, account)
    response = client.post(LOGOUT, headers=csrf_headers(session))
    assert response.status_code == 204
    assert "session=" in response.headers["set-cookie"].lower()  # cookie apagado
    assert client.get(ME).status_code == 401

    stored = rows(database, "SELECT revoked_at, revoked_reason FROM sessions WHERE user_id = :id", id=account.id)
    assert stored[0].revoked_reason == "logout"
    assert stored[0].revoked_at is not None


def test_a_revoked_session_cannot_be_reused_with_the_old_cookie(client: TestClient, make_user: MakeUser) -> None:
    session = login(client, make_user())
    old_cookie = client.cookies.get("session")
    client.post(LOGOUT, headers=csrf_headers(session))
    assert old_cookie
    client.cookies.set("session", old_cookie)
    assert client.get(ME).status_code == 401


def test_writes_need_the_csrf_token(client: TestClient, make_user: MakeUser) -> None:
    session = login(client, make_user())
    missing = client.post(LOGOUT)
    wrong = client.post(LOGOUT, headers={"X-CSRF-Token": "token-errado"})
    other = client.post(LOGOUT, headers={"X-CSRF-Token": login_other_csrf(client, make_user)})
    for response in (missing, wrong, other):
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "csrf_invalid"
    assert client.get(ME).status_code == 200  # a sessão continua de pé
    assert client.post(LOGOUT, headers=csrf_headers(session)).status_code == 204


def login_other_csrf(client: TestClient, make_user: MakeUser) -> str:
    """CSRF de OUTRA sessão: não vale para esta."""
    other = TestClient(client.app, base_url="http://testserver", headers={"Origin": "http://testserver"})
    return str(login(other, make_user())["csrfToken"])


def test_writes_need_the_exact_origin_even_with_a_valid_session(client: TestClient, make_user: MakeUser) -> None:
    session = login(client, make_user())
    client.headers.pop("Origin")
    response = client.post(LOGOUT, headers=csrf_headers(session))
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "origin_required"
    response = client.post(LOGOUT, headers={**csrf_headers(session), "Origin": "http://evil.example"})
    assert response.json()["error"]["code"] == "origin_not_allowed"


def test_reads_do_not_need_csrf(client: TestClient, make_user: MakeUser) -> None:
    login(client, make_user())
    assert client.get(ME).status_code == 200


def test_deactivating_the_user_kills_the_open_session_immediately(
    client: TestClient, make_user: MakeUser, database: Database
) -> None:
    account = make_user()
    login(client, account)
    assert client.get(ME).status_code == 200
    execute(database, "UPDATE users SET is_active = false, deactivated_at = now() WHERE id = :id", id=account.id)
    response = client.get(ME)
    assert response.status_code == 401


def test_logout_and_login_are_audited(client: TestClient, make_user: MakeUser, database: Database) -> None:
    account = make_user()
    session = login(client, account)
    client.post(LOGOUT, headers=csrf_headers(session))
    types = [row.event_type for row in rows(database, "SELECT event_type FROM audit_events ORDER BY id")]
    assert types == ["auth.login.success", "auth.logout"]
