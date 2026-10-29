"""Nenhuma rota privada pode ficar sem autenticação ou sem permissão declarada."""

from __future__ import annotations

from collections.abc import Callable, Iterator

from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute

from tcc_api.deps import current_auth
from tcc_api.main import ROUTERS
from tcc_api.security.rbac import Permission

PUBLIC = {("POST", "/api/v1/auth/login")}
# Rotas que só exigem estar autenticado (dados públicos da cadeia que o painel precisa para se organizar).
AUTHENTICATED_ONLY = {("GET", "/api/v1/chain/status")}


def _calls(dependant: Dependant) -> Iterator[Callable[..., object]]:
    for dependency in dependant.dependencies:
        if dependency.call is not None:
            yield dependency.call
        yield from _calls(dependency)


def _all_routes() -> list[APIRoute]:
    return [route for router in ROUTERS for route in router.routes if isinstance(route, APIRoute)]


def _api_routes() -> list[tuple[str, APIRoute]]:
    return [
        (method, route) for route in _all_routes() if route.path.startswith("/api/") for method in sorted(route.methods)
    ]


def test_the_api_exposes_routes() -> None:
    assert len(_api_routes()) >= 15


def test_every_route_needs_a_session_unless_it_is_explicitly_public() -> None:
    for method, route in _api_routes():
        if (method, route.path) in PUBLIC:
            continue
        assert current_auth in set(_calls(route.dependant)), f"{method} {route.path} não exige sessão"


def test_every_route_outside_auth_declares_a_permission() -> None:
    for method, route in _api_routes():
        if route.path.startswith("/api/v1/auth/") or (method, route.path) in AUTHENTICATED_ONLY:
            continue
        permissions = [getattr(call, "permission", None) for call in _calls(route.dependant)]
        declared = [item for item in permissions if item is not None]
        assert declared, f"{method} {route.path} não declara permissão"
        assert all(isinstance(item, Permission) for item in declared)


def test_infrastructure_routes_are_the_only_public_ones_outside_the_api_prefix() -> None:
    outside = {route.path for route in _all_routes() if not route.path.startswith("/api/")}
    assert outside == {"/healthz", "/readyz"}
