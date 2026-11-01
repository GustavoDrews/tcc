"""Nenhuma rota privada pode ficar sem autenticação ou sem permissão declarada."""

from __future__ import annotations

from collections.abc import Callable, Iterator

from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute

from tcc_api.dependencias import autenticacao_atual
from tcc_api.main import ROTEADORES
from tcc_api.security.rbac import Permissao

PUBLICAS = {("POST", "/api/v1/autenticacao/entrar")}
# Rotas que só exigem estar autenticado (dados públicos da cadeia que o painel precisa para se organizar).
SO_AUTENTICADAS = {("GET", "/api/v1/blockchain/estado")}


def _chamadas(dependant: Dependant) -> Iterator[Callable[..., object]]:
    for dependencia in dependant.dependencies:
        if dependencia.call is not None:
            yield dependencia.call
        yield from _chamadas(dependencia)


def _todas_rotas() -> list[APIRoute]:
    return [route for router in ROTEADORES for route in router.routes if isinstance(route, APIRoute)]


def _rotas_api() -> list[tuple[str, APIRoute]]:
    return [
        (method, route)
        for route in _todas_rotas()
        if route.path.startswith("/api/")
        for method in sorted(route.methods)
    ]


def test_a_api_expoe_rotas() -> None:
    assert len(_rotas_api()) >= 15


def test_toda_rota_exige_sessao_salvo_as_publicas() -> None:
    for method, route in _rotas_api():
        if (method, route.path) in PUBLICAS:
            continue
        assert autenticacao_atual in set(_chamadas(route.dependant)), f"{method} {route.path} não exige sessão"


def test_toda_rota_fora_da_autenticacao_declara_permissao() -> None:
    for method, route in _rotas_api():
        if route.path.startswith("/api/v1/autenticacao/") or (method, route.path) in SO_AUTENTICADAS:
            continue
        permissoes = [getattr(chamada, "permissao", None) for chamada in _chamadas(route.dependant)]
        declared = [item for item in permissoes if item is not None]
        assert declared, f"{method} {route.path} não declara permissão"
        assert all(isinstance(item, Permissao) for item in declared)


def test_rotas_de_infra_sao_as_unicas_publicas_fora_do_prefixo() -> None:
    outside = {route.path for route in _todas_rotas() if not route.path.startswith("/api/")}
    assert outside == {"/healthz", "/readyz"}
