"""Administração de usuários e sessões: criação, perfil, desativação, redefinição e proteções."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from starlette.requests import Request

from tcc_api.deps import AuthContext
from tcc_api.errors import AppError
from tcc_api.models import Role, User
from tcc_api.schemas import UserUpdate
from tcc_api.security.rbac import permissions_for
from tcc_api.services import users as users_service
from tests.integration.conftest import Account, Database
from tests.integration.helpers import csrf_headers, execute, login, new_client, rows

MakeUser = Callable[..., Account]
LOGIN = "/api/v1/auth/login"
ME = "/api/v1/auth/me"


def _admin(client: TestClient, make_user: MakeUser) -> tuple[Account, dict[str, str]]:
    account = make_user(role=Role.ADMIN)
    return account, csrf_headers(login(client, account))


def _create(
    client: TestClient, headers: dict[str, str], role: str = "employee", username: str = "novo.usuario"
) -> dict:
    response = client.post(
        "/api/v1/users", json={"username": username, "displayName": "Novo Usuário", "role": role}, headers=headers
    )
    assert response.status_code == 201, response.text
    body: dict = response.json()
    return body


def test_admin_creates_a_user_with_a_one_time_temporary_password(
    client: TestClient, make_user: MakeUser, database: Database
) -> None:
    admin, headers = _admin(client, make_user)
    body = _create(client, headers, role="manager")

    assert body["user"]["role"] == "manager"
    assert body["user"]["mustChangePassword"] is True
    assert body["user"]["isActive"] is True
    assert body["user"]["createdBy"] == str(admin.id)
    temporary = body["temporaryPassword"]
    assert len(temporary) >= 12

    stored = rows(database, "SELECT password_hash FROM users WHERE username = 'novo.usuario'")[0].password_hash
    assert stored.startswith("$argon2id$")
    assert temporary not in stored
    assert temporary not in str(rows(database, "SELECT details FROM audit_events WHERE event_type = 'user.created'"))
    # A senha provisória não é recuperável depois: nem na lista nem no detalhe.
    listed = client.get("/api/v1/users").text
    assert temporary not in listed
    assert "passwordHash" not in listed
    assert "password_hash" not in listed


def test_the_new_user_must_change_the_temporary_password_before_anything_else(
    client: TestClient, make_user: MakeUser
) -> None:
    _, headers = _admin(client, make_user)
    body = _create(client, headers, role="admin")
    other = new_client(client)
    session = other.post(LOGIN, json={"username": "novo.usuario", "password": body["temporaryPassword"]})
    assert session.status_code == 200
    assert session.json()["user"]["mustChangePassword"] is True

    blocked = other.get("/api/v1/users")  # mesmo sendo administrador
    assert blocked.status_code == 403
    assert blocked.json()["error"]["code"] == "password_change_required"
    assert other.get(ME).status_code == 200  # as rotas de /auth continuam abertas

    changed = other.post(
        "/api/v1/auth/change-password",
        json={"currentPassword": body["temporaryPassword"], "newPassword": "senha-definitiva-bem-longa"},
        headers=csrf_headers(session.json()),
    )
    assert changed.status_code == 204
    assert other.get("/api/v1/users").status_code == 200


def test_usernames_are_normalized_and_must_be_unique_and_valid(client: TestClient, make_user: MakeUser) -> None:
    _, headers = _admin(client, make_user)
    created = _create(client, headers, username="  Maria.Souza ")
    assert created["user"]["username"] == "maria.souza"

    duplicate = client.post(
        "/api/v1/users", json={"username": "MARIA.SOUZA", "displayName": "Outra", "role": "employee"}, headers=headers
    )
    assert (duplicate.status_code, duplicate.json()["error"]["code"]) == (409, "username_taken")

    for invalid in ("ab", "com espaço", "-comeca-mal", "x" * 65, "acentuação"):
        response = client.post(
            "/api/v1/users", json={"username": invalid, "displayName": "X", "role": "employee"}, headers=headers
        )
        assert response.status_code == 422, invalid
    bad_role = client.post(
        "/api/v1/users", json={"username": "valido.nome", "displayName": "X", "role": "superuser"}, headers=headers
    )
    assert bad_role.status_code == 422


@pytest.mark.parametrize(
    "extra",
    [
        {"isActive": False},
        {"mustChangePassword": False},
        {"passwordHash": "$argon2id$x"},
        {"password": "senha-escolhida-pelo-cliente"},
        {"id": str(uuid.uuid4())},
        {"createdBy": str(uuid.uuid4())},
    ],
)
def test_mass_assignment_is_rejected_on_create(client: TestClient, make_user: MakeUser, extra: dict) -> None:
    _, headers = _admin(client, make_user)
    payload = {"username": "alguem.novo", "displayName": "Alguém", "role": "employee", **extra}
    assert client.post("/api/v1/users", json=payload, headers=headers).status_code == 422


def test_list_filters_and_paginates(client: TestClient, make_user: MakeUser) -> None:
    _, headers = _admin(client, make_user)
    make_user(role=Role.MANAGER)
    make_user(role=Role.EMPLOYEE)
    make_user(role=Role.EMPLOYEE, is_active=False)

    everyone = client.get("/api/v1/users").json()
    assert len(everyone) == 4
    assert {user["role"] for user in client.get("/api/v1/users", params={"role": "employee"}).json()} == {"employee"}
    inactive = client.get("/api/v1/users", params={"isActive": "false"}).json()
    assert len(inactive) == 1
    assert inactive[0]["isActive"] is False
    assert len(client.get("/api/v1/users", params={"limit": 2}).json()) == 2
    assert len(client.get("/api/v1/users", params={"limit": 2, "offset": 3}).json()) == 1
    assert client.get("/api/v1/users", params={"limit": 0}).status_code == 422
    assert client.get("/api/v1/users", params={"limit": 501}).status_code == 422
    assert headers  # sessão de administrador válida


def test_unknown_user_is_404_and_a_malformed_id_is_422(client: TestClient, make_user: MakeUser) -> None:
    _admin(client, make_user)
    assert client.get(f"/api/v1/users/{uuid.uuid4()}").status_code == 404
    assert client.get("/api/v1/users/nao-e-uuid").status_code == 422


def test_changing_a_role_drops_the_target_sessions_and_is_audited(
    client: TestClient, make_user: MakeUser, database: Database
) -> None:
    _, headers = _admin(client, make_user)
    employee = make_user(role=Role.EMPLOYEE)
    other = new_client(client)
    login(other, employee)
    assert other.get(ME).status_code == 200

    response = client.patch(f"/api/v1/users/{employee.id}", json={"role": "manager"}, headers=headers)
    assert response.status_code == 200
    assert response.json()["role"] == "manager"
    assert other.get(ME).status_code == 401  # a sessão antiga não leva o perfil novo escondido

    relogged = new_client(client)
    assert "bills.cancel" in login(relogged, employee)["permissions"]
    event = rows(database, "SELECT details, target_id FROM audit_events WHERE event_type = 'user.role_changed'")[0]
    assert event.details == {"previous_role": "employee", "new_role": "manager", "sessions_revoked": 1}
    assert event.target_id == str(employee.id)


def test_nobody_changes_their_own_role(client: TestClient, make_user: MakeUser) -> None:
    admin, headers = _admin(client, make_user)
    response = client.patch(f"/api/v1/users/{admin.id}", json={"role": "employee"}, headers=headers)
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "cannot_modify_self"
    assert client.get(ME).json()["user"]["role"] == "admin"


def test_updating_only_the_display_name_keeps_sessions(client: TestClient, make_user: MakeUser) -> None:
    _, headers = _admin(client, make_user)
    employee = make_user()
    other = new_client(client)
    login(other, employee)
    response = client.patch(f"/api/v1/users/{employee.id}", json={"displayName": "Nome Novo"}, headers=headers)
    assert response.status_code == 200
    assert response.json()["displayName"] == "Nome Novo"
    assert other.get(ME).status_code == 200


def test_patch_needs_a_change_and_refuses_unknown_fields(client: TestClient, make_user: MakeUser) -> None:
    _, headers = _admin(client, make_user)
    employee = make_user()
    path = f"/api/v1/users/{employee.id}"
    assert client.patch(path, json={}, headers=headers).status_code == 422
    for extra in (
        {"isActive": False},
        {"mustChangePassword": False},
        {"username": "outro.nome"},
        {"passwordHash": "x"},
    ):
        assert client.patch(path, json={"role": "manager", **extra}, headers=headers).status_code == 422
    assert client.patch(path, json={"role": "root"}, headers=headers).status_code == 422


def test_deactivation_ends_sessions_blocks_login_and_is_reversible(
    client: TestClient, make_user: MakeUser, database: Database
) -> None:
    _, headers = _admin(client, make_user)
    employee = make_user()
    other = new_client(client)
    login(other, employee)

    response = client.post(f"/api/v1/users/{employee.id}/deactivate", headers=headers)
    assert response.status_code == 200
    assert response.json()["isActive"] is False
    assert response.json()["deactivatedAt"] is not None
    assert other.get(ME).status_code == 401  # a sessão aberta cai na hora

    again = new_client(client).post(LOGIN, json={"username": employee.username, "password": employee.password})
    assert (again.status_code, again.json()["error"]["code"]) == (401, "invalid_credentials")

    conflict = client.post(f"/api/v1/users/{employee.id}/deactivate", headers=headers)
    assert (conflict.status_code, conflict.json()["error"]["code"]) == (409, "already_inactive")

    restored = client.post(f"/api/v1/users/{employee.id}/reactivate", headers=headers)
    assert restored.status_code == 200
    assert restored.json()["isActive"] is True
    assert (
        new_client(client).post(LOGIN, json={"username": employee.username, "password": employee.password}).status_code
        == 200
    )
    assert client.post(f"/api/v1/users/{employee.id}/reactivate", headers=headers).status_code == 409

    kinds = [
        row.event_type
        for row in rows(database, "SELECT event_type FROM audit_events WHERE target_type = 'user' ORDER BY id")
    ]
    assert kinds == ["user.deactivated", "user.reactivated"]


def test_nobody_deactivates_themselves(client: TestClient, make_user: MakeUser) -> None:
    admin, headers = _admin(client, make_user)
    response = client.post(f"/api/v1/users/{admin.id}/deactivate", headers=headers)
    assert (response.status_code, response.json()["error"]["code"]) == (403, "cannot_modify_self")
    assert client.get(ME).status_code == 200


def _service_context(
    database: Database, client: TestClient, actor_id: uuid.UUID
) -> tuple[Session, Request, AuthContext]:
    """Chama o serviço direto, com um ator que NÃO é o alvo, para exercitar a trava do último administrador."""
    db = Session(create_engine(database.app_url))
    actor = db.get(User, actor_id)
    assert actor is not None
    request = Request(
        {"type": "http", "method": "POST", "path": "/", "headers": [], "app": client.app, "query_string": b""}
    )
    context = AuthContext(
        user=actor,
        session=None,  # type: ignore[arg-type]
        token="x",
        permissions=permissions_for(actor.role),
        csrf_token="x",
    )
    return db, request, context


def test_the_last_active_admin_can_be_neither_deactivated_nor_demoted(
    client: TestClient, make_user: MakeUser, database: Database
) -> None:
    only_admin = make_user(role=Role.ADMIN)
    manager = make_user(role=Role.MANAGER)  # ator qualquer que não seja o alvo
    db, request, context = _service_context(database, client, manager.id)
    target = db.get(User, only_admin.id)
    assert target is not None
    with pytest.raises(AppError) as error:
        users_service.deactivate_user(request, db, context, target)
    assert error.value.code == "last_admin"
    with pytest.raises(AppError) as error:
        users_service.update_user(request, db, context, target, UserUpdate(role=Role.MANAGER))
    assert error.value.code == "last_admin"
    db.rollback()
    assert rows(database, "SELECT is_active, role FROM users WHERE id = :id", id=only_admin.id)[0].is_active is True


def test_an_admin_can_be_demoted_while_another_active_admin_remains(
    client: TestClient, make_user: MakeUser, database: Database
) -> None:
    first = make_user(role=Role.ADMIN)
    second = make_user(role=Role.ADMIN)
    db, request, context = _service_context(database, client, first.id)
    target = db.get(User, second.id)
    assert target is not None
    users_service.update_user(request, db, context, target, UserUpdate(role=Role.MANAGER))
    assert rows(database, "SELECT role FROM users WHERE id = :id", id=second.id)[0].role == "manager"
    db.close()


def test_reset_password_forces_a_change_and_drops_sessions(client: TestClient, make_user: MakeUser) -> None:
    _, headers = _admin(client, make_user)
    employee = make_user()
    other = new_client(client)
    login(other, employee)

    response = client.post(f"/api/v1/users/{employee.id}/reset-password", headers=headers)
    assert response.status_code == 200
    temporary = response.json()["temporaryPassword"]
    assert other.get(ME).status_code == 401
    assert (
        new_client(client).post(LOGIN, json={"username": employee.username, "password": employee.password}).status_code
        == 401
    )
    fresh = new_client(client).post(LOGIN, json={"username": employee.username, "password": temporary})
    assert fresh.status_code == 200
    assert fresh.json()["user"]["mustChangePassword"] is True


def test_nobody_resets_their_own_password_through_the_admin_route(client: TestClient, make_user: MakeUser) -> None:
    admin, headers = _admin(client, make_user)
    response = client.post(f"/api/v1/users/{admin.id}/reset-password", headers=headers)
    assert (response.status_code, response.json()["error"]["code"]) == (403, "cannot_modify_self")


def test_sessions_can_be_listed_and_revoked_one_by_one_or_all(client: TestClient, make_user: MakeUser) -> None:
    _, headers = _admin(client, make_user)
    employee = make_user()
    first, second = new_client(client), new_client(client)
    login(first, employee)
    login(second, employee)

    listed = client.get(f"/api/v1/users/{employee.id}/sessions").json()
    assert len(listed) == 2
    assert all(item["revokedAt"] is None for item in listed)
    assert "tokenHash" not in client.get(f"/api/v1/users/{employee.id}/sessions").text

    one = client.delete(f"/api/v1/sessions/{listed[0]['id']}", headers=headers)
    assert one.status_code == 204
    assert [first.get(ME).status_code, second.get(ME).status_code].count(401) == 1
    assert len(client.get(f"/api/v1/users/{employee.id}/sessions").json()) == 1
    assert len(client.get(f"/api/v1/users/{employee.id}/sessions", params={"includeRevoked": "true"}).json()) == 2

    everything = client.delete(f"/api/v1/users/{employee.id}/sessions", headers=headers)
    assert everything.status_code == 200
    assert everything.json() == {"revoked": 1}
    assert first.get(ME).status_code == 401
    assert second.get(ME).status_code == 401

    assert client.delete(f"/api/v1/sessions/{uuid.uuid4()}", headers=headers).status_code == 404
    assert client.get(f"/api/v1/users/{uuid.uuid4()}/sessions").status_code == 404


def test_privilege_escalation_attempts_by_non_admins_all_fail(
    client: TestClient, make_user: MakeUser, database: Database
) -> None:
    employee = make_user(role=Role.EMPLOYEE)
    manager = make_user(role=Role.MANAGER)
    victim = make_user(role=Role.EMPLOYEE)
    for actor in (employee, manager):
        browser = new_client(client)
        headers = csrf_headers(login(browser, actor))
        attempts = [
            browser.patch(f"/api/v1/users/{actor.id}", json={"role": "admin"}, headers=headers),
            browser.post(
                "/api/v1/users", json={"username": "backdoor", "displayName": "X", "role": "admin"}, headers=headers
            ),
            browser.post(f"/api/v1/users/{victim.id}/reset-password", headers=headers),
            browser.post(f"/api/v1/users/{victim.id}/deactivate", headers=headers),
            browser.get("/api/v1/users"),
        ]
        assert [response.status_code for response in attempts] == [403] * 5, actor.role
    assert rows(database, "SELECT count(*) AS n FROM users")[0].n == 3  # as tentativas não criaram nem mudaram ninguém
    assert rows(database, "SELECT count(*) AS n FROM users WHERE role = 'admin'")[0].n == 0


def test_denied_attempts_are_audited_without_the_request_body(
    client: TestClient, make_user: MakeUser, database: Database
) -> None:
    employee = make_user(role=Role.EMPLOYEE)
    headers = csrf_headers(login(client, employee))
    client.post(
        "/api/v1/users",
        json={"username": "backdoor", "displayName": "X", "role": "admin", "password": "tentativa-secreta-1"},
        headers=headers,
    )
    denied = rows(database, "SELECT actor_user_id, details FROM audit_events WHERE event_type = 'authz.denied'")
    assert len(denied) == 1
    assert denied[0].actor_user_id == employee.id
    assert denied[0].details == {"permission": "users.manage", "method": "POST", "path": "/api/v1/users"}
    assert "tentativa-secreta" not in str(denied[0].details)
    assert rows(database, "SELECT count(*) AS n FROM users WHERE username = 'backdoor'")[0].n == 0


def test_a_deactivated_admin_cannot_use_an_old_session(
    client: TestClient, make_user: MakeUser, database: Database
) -> None:
    admin, _ = _admin(client, make_user)
    execute(
        database,
        "UPDATE users SET is_active = false, deactivated_at = :now WHERE id = :id",
        id=admin.id,
        now=datetime.now(UTC),
    )
    assert client.get("/api/v1/users").status_code == 401
