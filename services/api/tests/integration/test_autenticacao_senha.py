"""Troca da própria senha: verificação, política, revogação das outras sessões e limite."""

from __future__ import annotations

import json
from collections.abc import Callable

from fastapi.testclient import TestClient

from tests.integration.auxiliares import cabecalhos_csrf, entrar, linhas
from tests.integration.conftest import Account, Banco

NovoUsuario = Callable[..., Account]
TROCAR_SENHA = "/api/v1/autenticacao/trocar-senha"
SENHA_NOVA = "outra-senha-bem-longa-9"


def _segunda_sessao(navegador_teste: TestClient, account: Account) -> TestClient:
    outro = TestClient(navegador_teste.app, base_url="http://testserver", headers={"Origin": "http://testserver"})
    entrar(outro, account)
    return outro


def test_trocar_senha_substitui_e_derruba_as_outras_sessoes(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    account = novo_usuario()
    sessao = entrar(navegador_teste, account)
    outro = _segunda_sessao(navegador_teste, account)

    resposta = navegador_teste.post(
        TROCAR_SENHA,
        json={"senhaAtual": account.senha, "novaSenha": SENHA_NOVA},
        headers=cabecalhos_csrf(sessao),
    )
    assert resposta.status_code == 204

    assert navegador_teste.get("/api/v1/autenticacao/eu").status_code == 200  # a sessão atual continua
    assert outro.get("/api/v1/autenticacao/eu").status_code == 401  # as outras caem
    novo = TestClient(navegador_teste.app, base_url="http://testserver", headers={"Origin": "http://testserver"})
    assert (
        novo.post("/api/v1/autenticacao/entrar", json={"usuario": account.usuario, "senha": account.senha}).status_code
        == 401
    )
    assert (
        novo.post("/api/v1/autenticacao/entrar", json={"usuario": account.usuario, "senha": SENHA_NOVA}).status_code
        == 200
    )

    evento = linhas(banco, "SELECT detalhes FROM eventos_auditoria WHERE tipo_evento = 'autenticacao.senha.alterada'")[
        0
    ]
    assert evento.detalhes == {"sessoes_revogadas": 1}


def test_marca_de_senha_provisoria_e_limpa(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    account = novo_usuario(precisa_trocar_senha=True)
    sessao = entrar(navegador_teste, account)
    assert sessao["usuario"]["precisaTrocarSenha"] is True
    navegador_teste.post(
        TROCAR_SENHA, json={"senhaAtual": account.senha, "novaSenha": SENHA_NOVA}, headers=cabecalhos_csrf(sessao)
    )
    assert navegador_teste.get("/api/v1/autenticacao/eu").json()["usuario"]["precisaTrocarSenha"] is False


def test_senha_atual_errada_e_recusada_e_auditada(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    account = novo_usuario()
    sessao = entrar(navegador_teste, account)
    resposta = navegador_teste.post(
        TROCAR_SENHA,
        json={"senhaAtual": "nao-e-esta-senha-1", "novaSenha": SENHA_NOVA},
        headers=cabecalhos_csrf(sessao),
    )
    assert resposta.status_code == 403
    assert resposta.json()["erro"]["codigo"] == "senha_atual_invalida"
    assert navegador_teste.get("/api/v1/autenticacao/eu").status_code == 200  # não derruba a sessão
    falhou = linhas(
        banco, "SELECT resultado FROM eventos_auditoria WHERE tipo_evento = 'autenticacao.senha.falha_troca'"
    )
    assert [linha.resultado for linha in falhou] == ["falha"]


def test_adivinhar_a_senha_atual_com_sessao_e_limitado(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    account = novo_usuario()
    sessao = entrar(navegador_teste, account)
    for _ in range(5):
        assert (
            navegador_teste.post(
                TROCAR_SENHA,
                json={"senhaAtual": "chute-errado-123", "novaSenha": SENHA_NOVA},
                headers=cabecalhos_csrf(sessao),
            ).status_code
            == 403
        )
    bloqueado = navegador_teste.post(
        TROCAR_SENHA, json={"senhaAtual": account.senha, "novaSenha": SENHA_NOVA}, headers=cabecalhos_csrf(sessao)
    )
    assert bloqueado.status_code == 429


def test_senha_nova_fraca_e_recusada_com_motivo(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    account = novo_usuario(usuario="carla.souza")
    sessao = entrar(navegador_teste, account)
    cases = {
        "curta": "pelo menos 12",
        "carla.souza-tem-12": "nome de usuário",
        account.senha: "diferente da atual",
    }
    for nova_senha, trecho in cases.items():
        resposta = navegador_teste.post(
            TROCAR_SENHA,
            json={"senhaAtual": account.senha, "novaSenha": nova_senha},
            headers=cabecalhos_csrf(sessao),
        )
        assert resposta.status_code == 422, nova_senha
        assert resposta.json()["erro"]["codigo"] == "senha_fraca"
        assert trecho in resposta.json()["erro"]["mensagem"]
        assert nova_senha not in json.dumps(resposta.json())
    # a senha antiga segue valendo
    novo = TestClient(navegador_teste.app, base_url="http://testserver", headers={"Origin": "http://testserver"})
    assert (
        novo.post("/api/v1/autenticacao/entrar", json={"usuario": account.usuario, "senha": account.senha}).status_code
        == 200
    )


def test_trocar_senha_exige_csrf_e_sessao(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    account = novo_usuario()
    corpo = {"senhaAtual": account.senha, "novaSenha": SENHA_NOVA}
    assert navegador_teste.post(TROCAR_SENHA, json=corpo).status_code == 401
    entrar(navegador_teste, account)
    assert navegador_teste.post(TROCAR_SENHA, json=corpo).status_code == 403  # sem X-CSRF-Token
