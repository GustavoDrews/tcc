"""Leitura da trilha de auditoria: só o administrador, com filtros e paginação por chave."""

from __future__ import annotations

import json
from collections.abc import Callable

from fastapi.testclient import TestClient

from tcc_api.models import Role
from tests.integration.conftest import Account
from tests.integration.helpers import csrf_headers, login, new_client

MakeUser = Callable[..., Account]
EVENTS = "/api/v1/audit-events"


def _admin(client: TestClient, make_user: MakeUser) -> Account:
    admin = make_user(role=Role.ADMIN)
    login(client, admin)
    return admin


def _generate_activity(client: TestClient, make_user: MakeUser) -> Account:
    employee = make_user(role=Role.EMPLOYEE)
    browser = new_client(client)
    session = login(browser, employee)
    browser.post(
        "/api/v1/users", json={"username": "x.y.z", "displayName": "X", "role": "admin"}, headers=csrf_headers(session)
    )
    new_client(client).post("/api/v1/auth/login", json={"username": employee.username, "password": "errada-errada-12"})
    return employee


def test_the_admin_reads_events_newest_first_and_without_secrets(client: TestClient, make_user: MakeUser) -> None:
    admin = _admin(client, make_user)
    employee = _generate_activity(client, make_user)
    response = client.get(EVENTS)
    assert response.status_code == 200
    events = response.json()
    ids = [event["id"] for event in events]
    assert ids == sorted(ids, reverse=True)
    assert {"auth.login.success", "authz.denied", "auth.login.failure"} <= {event["eventType"] for event in events}
    dump = json.dumps(events)
    for secret in ("errada-errada-12", employee.password, admin.password, "$argon2"):
        assert secret not in dump


def test_filters_narrow_the_result(client: TestClient, make_user: MakeUser) -> None:
    _admin(client, make_user)
    employee = _generate_activity(client, make_user)

    denied = client.get(EVENTS, params={"outcome": "denied"}).json()
    assert denied
    assert {event["outcome"] for event in denied} == {"denied"}
    failures = client.get(EVENTS, params={"eventType": "auth.login.failure"}).json()
    assert {event["eventType"] for event in failures} == {"auth.login.failure"}
    by_actor = client.get(EVENTS, params={"actorUserId": str(employee.id)}).json()
    assert by_actor
    assert {event["actorUserId"] for event in by_actor} == {str(employee.id)}
    assert client.get(EVENTS, params={"outcome": "talvez"}).status_code == 422
    assert client.get(EVENTS, params={"actorUserId": "nao-e-uuid"}).status_code == 422


def test_keyset_pagination_walks_the_whole_trail_without_repeats(client: TestClient, make_user: MakeUser) -> None:
    _admin(client, make_user)
    _generate_activity(client, make_user)
    for _ in range(3):  # mais eventos que o tamanho da página
        new_client(client).post("/api/v1/auth/login", json={"username": "fantasma", "password": "errada-errada-12"})
    everything = client.get(EVENTS, params={"limit": 500}).json()
    assert len(everything) >= 7

    seen: list[int] = []
    cursor: int | None = None
    while True:
        params: dict[str, int] = {"limit": 2}
        if cursor is not None:
            params["beforeId"] = cursor
        page = client.get(EVENTS, params=params).json()
        if not page:
            break
        assert len(page) <= 2
        seen.extend(event["id"] for event in page)
        cursor = page[-1]["id"]
    assert seen == [event["id"] for event in everything]
    assert client.get(EVENTS, params={"limit": 0}).status_code == 422
    assert client.get(EVENTS, params={"limit": 501}).status_code == 422


def test_managers_and_employees_cannot_read_the_trail(client: TestClient, make_user: MakeUser) -> None:
    for role in (Role.MANAGER, Role.EMPLOYEE):
        browser = new_client(client)
        login(browser, make_user(role=role))
        response = browser.get(EVENTS)
        assert (response.status_code, response.json()["error"]["code"]) == (403, "forbidden")


def test_the_trail_cannot_be_changed_through_the_api(client: TestClient, make_user: MakeUser) -> None:
    _admin(client, make_user)
    headers = csrf_headers(client.get("/api/v1/auth/me").json())
    for method in ("POST", "PUT", "PATCH", "DELETE"):
        assert client.request(method, EVENTS, json={}, headers=headers).status_code == 405
