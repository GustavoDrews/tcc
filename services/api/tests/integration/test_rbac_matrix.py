"""Matriz de acesso aplicada na API: cada rota privada contra {anônimo, administrador, gerente, funcionário}.

A tabela abaixo é a fonte do teste e precisa listar TODAS as rotas (um teste confere). Ao criar uma rota nova, ela
entra aqui com a permissão que a protege; o resultado esperado sai de `ROLE_PERMISSIONS`, nunca de uma lista paralela.
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Callable

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from tcc_api.main import ROUTERS
from tcc_api.models import Role
from tcc_api.security.rbac import Permission, permissions_for
from tests.integration.conftest import Account, Database
from tests.integration.helpers import csrf_headers, login, new_client, rows

MakeUser = Callable[..., Account]

# (método, caminho, permissão que protege | None = basta estar autenticado | tupla = qualquer uma delas)
# `{uuid}` e `{int}` indicam o tipo do parâmetro de caminho, para o pedido passar da validação quando autorizado.
P = Permission
ROUTES: list[tuple[str, str, Permission | tuple[Permission, ...] | None]] = [
    ("POST", "/api/v1/auth/logout", None),
    ("GET", "/api/v1/auth/me", None),
    ("POST", "/api/v1/auth/change-password", None),
    ("GET", "/api/v1/chain/status", None),
    ("GET", "/api/v1/users", P.USERS_MANAGE),
    ("POST", "/api/v1/users", P.USERS_MANAGE),
    ("GET", "/api/v1/users/{uuid}", P.USERS_MANAGE),
    ("PATCH", "/api/v1/users/{uuid}", P.USERS_MANAGE),
    ("POST", "/api/v1/users/{uuid}/deactivate", P.USERS_MANAGE),
    ("POST", "/api/v1/users/{uuid}/reactivate", P.USERS_MANAGE),
    ("POST", "/api/v1/users/{uuid}/reset-password", P.USERS_MANAGE),
    ("GET", "/api/v1/users/{uuid}/sessions", P.USERS_MANAGE),
    ("DELETE", "/api/v1/users/{uuid}/sessions", P.USERS_MANAGE),
    ("DELETE", "/api/v1/sessions/{uuid}", P.USERS_MANAGE),
    ("GET", "/api/v1/audit-events", P.AUDIT_READ),
    ("GET", "/api/v1/wallets", P.WALLETS_MANAGE),
    ("POST", "/api/v1/wallets", P.WALLETS_MANAGE),
    ("POST", "/api/v1/governance/transactions", P.GOVERNANCE_CONFIRM),
    ("GET", "/api/v1/operations", (P.OPERATIONS_READ_ALL, P.OPERATIONS_READ_OWN)),
    ("GET", "/api/v1/operations/{uuid}", (P.OPERATIONS_READ_ALL, P.OPERATIONS_READ_OWN)),
    ("POST", "/api/v1/meters", P.METERS_REGISTER),
    ("PUT", "/api/v1/meters/{int}/customer", P.CUSTOMER_ASSIGN),
    ("PUT", "/api/v1/meters/{int}/firmware-version", P.METERS_SET_FIRMWARE_VERSION),
    ("POST", "/api/v1/meters/{int}/activate", P.METERS_SET_ACTIVE),
    ("POST", "/api/v1/meters/{int}/deactivate", P.METERS_SET_ACTIVE),
    ("POST", "/api/v1/meters/{int}/tamper/clear", P.TAMPER_CLEAR),
    ("POST", "/api/v1/meters/{int}/customer-change", P.CUSTOMER_CHANGE),
    ("DELETE", "/api/v1/meters/{int}/customer-change", P.CUSTOMER_CHANGE),
    ("POST", "/api/v1/meters/{int}/customer-change/apply", P.CUSTOMER_CHANGE),
    ("POST", "/api/v1/bills", P.BILLS_CREATE),
    ("POST", "/api/v1/bills/{int}/cancel", P.BILLS_CANCEL),
]
ACTORS = [None, Role.ADMIN, Role.MANAGER, Role.EMPLOYEE]


_PATH_KIND = {"user_id": "uuid", "session_id": "uuid", "operation_id": "uuid", "meter_id": "int", "bill_id": "int"}


def _normalized(path: str) -> str:
    return re.sub(r"\{([a-z_]+)\}", lambda match: "{" + _PATH_KIND[match.group(1)] + "}", path)


def test_the_table_lists_every_private_route() -> None:
    declared = {(method, path) for method, path, _ in ROUTES}
    actual = {
        (method, _normalized(route.path))
        for router in ROUTERS
        for route in router.routes
        if isinstance(route, APIRoute) and route.path.startswith("/api/") and route.path != "/api/v1/auth/login"
        for method in route.methods
    }
    assert declared == actual


def _send(browser: TestClient, method: str, path: str, headers: dict[str, str]) -> int:
    url = path.replace("{uuid}", str(uuid.uuid4())).replace("{int}", "1")
    body = {} if method in {"POST", "PATCH", "PUT"} else None
    response = browser.request(method, url, json=body, headers=headers)
    return response.status_code


def _allowed(role: Role, permission: Permission | tuple[Permission, ...] | None) -> bool:
    if permission is None:
        return True
    needed = permission if isinstance(permission, tuple) else (permission,)
    return any(item in permissions_for(role) for item in needed)


@pytest.mark.parametrize(("method", "path", "permission"), ROUTES, ids=[f"{m} {p}" for m, p, _ in ROUTES])
@pytest.mark.parametrize("role", ACTORS, ids=lambda role: role.value if role else "anonimo")
def test_access_follows_the_permission_matrix(
    client: TestClient,
    make_user: MakeUser,
    method: str,
    path: str,
    permission: Permission | tuple[Permission, ...] | None,
    role: Role | None,
) -> None:
    browser = new_client(client)
    headers: dict[str, str] = {}
    if role is not None:
        headers = csrf_headers(login(browser, make_user(role=role)))

    status = _send(browser, method, path, headers)

    if role is None:
        assert status == 401
    elif not _allowed(role, permission):
        assert status == 403
    else:
        assert status not in {401, 403}, f"{role.value} deveria passar da autorização em {method} {path}"


@pytest.mark.parametrize(
    ("method", "path", "permission"), [r for r in ROUTES if r[2] is not None], ids=lambda v: str(v)
)
def test_a_pending_password_change_blocks_every_permissioned_route(
    client: TestClient,
    make_user: MakeUser,
    method: str,
    path: str,
    permission: Permission | tuple[Permission, ...] | None,
) -> None:
    admin = make_user(role=Role.ADMIN, must_change_password=True)
    browser = new_client(client)
    headers = csrf_headers(login(browser, admin))
    url = path.replace("{uuid}", str(uuid.uuid4())).replace("{int}", "1")
    response = browser.request(method, url, json={} if method in {"POST", "PATCH", "PUT"} else None, headers=headers)
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "password_change_required"


def test_unauthorized_calls_never_reach_the_handler(
    client: TestClient, make_user: MakeUser, database: Database
) -> None:
    employee = make_user(role=Role.EMPLOYEE)
    browser = new_client(client)
    headers = csrf_headers(login(browser, employee))
    for method, path, permission in ROUTES:
        if permission is not None:
            _send(browser, method, path, headers)
    assert rows(database, "SELECT count(*) AS n FROM users")[0].n == 1
    denied = rows(database, "SELECT count(*) AS n FROM audit_events WHERE event_type = 'authz.denied'")[0].n
    assert denied == sum(1 for _, _, permission in ROUTES if not _allowed(Role.EMPLOYEE, permission))
