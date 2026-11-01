"""Leitura da trilha de auditoria: só o administrador, com filtros e paginação por chave."""

from __future__ import annotations

import json
from collections.abc import Callable

from fastapi.testclient import TestClient

from tcc_api.modelos import Perfil
from tests.integration.auxiliares import cabecalhos_csrf, entrar, novo_navegador
from tests.integration.conftest import Account

NovoUsuario = Callable[..., Account]
EVENTOS = "/api/v1/eventos-auditoria"


def _administrador(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> Account:
    administrador = novo_usuario(perfil=Perfil.ADMINISTRADOR)
    entrar(navegador_teste, administrador)
    return administrador


def _gerar_atividade(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> Account:
    funcionario = novo_usuario(perfil=Perfil.FUNCIONARIO)
    navegador = novo_navegador(navegador_teste)
    sessao = entrar(navegador, funcionario)
    navegador.post(
        "/api/v1/usuarios",
        json={"usuario": "x.y.z", "nomeExibicao": "X", "perfil": "administrador"},
        headers=cabecalhos_csrf(sessao),
    )
    novo_navegador(navegador_teste).post(
        "/api/v1/autenticacao/entrar", json={"usuario": funcionario.usuario, "senha": "errada-errada-12"}
    )
    return funcionario


def test_administrador_le_eventos_do_mais_novo_e_sem_segredos(
    navegador_teste: TestClient, novo_usuario: NovoUsuario
) -> None:
    administrador = _administrador(navegador_teste, novo_usuario)
    funcionario = _gerar_atividade(navegador_teste, novo_usuario)
    resposta = navegador_teste.get(EVENTOS)
    assert resposta.status_code == 200
    eventos = resposta.json()
    ids = [evento["id"] for evento in eventos]
    assert ids == sorted(ids, reverse=True)
    assert {"autenticacao.login.sucesso", "autorizacao.negada", "autenticacao.login.falha"} <= {
        evento["tipoEvento"] for evento in eventos
    }
    dump = json.dumps(eventos)
    for segredo in ("errada-errada-12", funcionario.senha, administrador.senha, "$argon2"):
        assert segredo not in dump


def test_filtros_restringem_o_resultado(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    _administrador(navegador_teste, novo_usuario)
    funcionario = _gerar_atividade(navegador_teste, novo_usuario)

    negado = navegador_teste.get(EVENTOS, params={"resultado": "negado"}).json()
    assert negado
    assert {evento["resultado"] for evento in negado} == {"negado"}
    failures = navegador_teste.get(EVENTOS, params={"tipoEvento": "autenticacao.login.falha"}).json()
    assert {evento["tipoEvento"] for evento in failures} == {"autenticacao.login.falha"}
    by_actor = navegador_teste.get(EVENTOS, params={"idUsuarioAtor": str(funcionario.id)}).json()
    assert by_actor
    assert {evento["idUsuarioAtor"] for evento in by_actor} == {str(funcionario.id)}
    assert navegador_teste.get(EVENTOS, params={"resultado": "talvez"}).status_code == 422
    assert navegador_teste.get(EVENTOS, params={"idUsuarioAtor": "nao-e-uuid"}).status_code == 422


def test_paginacao_por_chave_percorre_a_trilha_sem_repetir(
    navegador_teste: TestClient, novo_usuario: NovoUsuario
) -> None:
    _administrador(navegador_teste, novo_usuario)
    _gerar_atividade(navegador_teste, novo_usuario)
    for _ in range(3):  # mais eventos que o tamanho da página
        novo_navegador(navegador_teste).post(
            "/api/v1/autenticacao/entrar", json={"usuario": "fantasma", "senha": "errada-errada-12"}
        )
    tudo = navegador_teste.get(EVENTOS, params={"limite": 500}).json()
    assert len(tudo) >= 7

    seen: list[int] = []
    cursor: int | None = None
    while True:
        parametros: dict[str, int] = {"limite": 2}
        if cursor is not None:
            parametros["antesDoId"] = cursor
        page = navegador_teste.get(EVENTOS, params=parametros).json()
        if not page:
            break
        assert len(page) <= 2
        seen.extend(evento["id"] for evento in page)
        cursor = page[-1]["id"]
    assert seen == [evento["id"] for evento in tudo]
    assert navegador_teste.get(EVENTOS, params={"limite": 0}).status_code == 422
    assert navegador_teste.get(EVENTOS, params={"limite": 501}).status_code == 422


def test_gerente_e_funcionario_nao_leem_a_trilha(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    for perfil in (Perfil.GERENTE, Perfil.FUNCIONARIO):
        navegador = novo_navegador(navegador_teste)
        entrar(navegador, novo_usuario(perfil=perfil))
        resposta = navegador.get(EVENTOS)
        assert (resposta.status_code, resposta.json()["erro"]["codigo"]) == (403, "proibido")


def test_trilha_nao_muda_pela_api(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    _administrador(navegador_teste, novo_usuario)
    headers = cabecalhos_csrf(navegador_teste.get("/api/v1/autenticacao/eu").json())
    for method in ("POST", "PUT", "PATCH", "DELETE"):
        assert navegador_teste.request(method, EVENTOS, json={}, headers=headers).status_code == 405
