"""Sessão: /me, expiração ociosa e absoluta, revogação, desativação, logout e CSRF."""

from __future__ import annotations

from collections.abc import Callable

from fastapi.testclient import TestClient

from tcc_api.modelos import Perfil
from tests.integration.auxiliares import cabecalhos_csrf, entrar, executar, linhas
from tests.integration.conftest import Account, Banco, RelogioFalso

NovoUsuario = Callable[..., Account]
EU = "/api/v1/autenticacao/eu"
SAIR = "/api/v1/autenticacao/sair"


def test_eu_exige_sessao(navegador_teste: TestClient) -> None:
    resposta = navegador_teste.get(EU)
    assert resposta.status_code == 401
    assert resposta.json()["erro"]["codigo"] == "nao_autenticado"


def test_eu_devolve_perfil_permissoes_e_token_csrf_estavel(
    navegador_teste: TestClient, novo_usuario: NovoUsuario
) -> None:
    account = novo_usuario(perfil=Perfil.GERENTE)
    sessao = entrar(navegador_teste, account)
    me = navegador_teste.get(EU).json()
    assert me["usuario"]["usuario"] == account.usuario
    assert me["usuario"]["perfil"] == "gerente"
    assert "cobrancas.cancelar" in me["permissoes"]
    assert "usuarios.gerenciar" not in me["permissoes"]
    assert me["tokenCsrf"] == sessao["tokenCsrf"]  # recalculado do cookie, igual ao do login
    assert me["permissoes"] == sorted(me["permissoes"])


def test_cookie_lixo_nao_e_sessao(navegador_teste: TestClient) -> None:
    navegador_teste.cookies.set("sessao", "valor-inventado")
    assert navegador_teste.get(EU).status_code == 401


def test_cada_login_tem_sessao_e_token_csrf_proprios(
    navegador_teste: TestClient, navegador_cru: TestClient, novo_usuario: NovoUsuario
) -> None:
    account = novo_usuario()
    primeiro = entrar(navegador_teste, account)
    second_client = TestClient(
        navegador_teste.app, base_url="http://testserver", headers={"Origin": "http://testserver"}
    )
    segundo = entrar(second_client, account)
    assert primeiro["tokenCsrf"] != segundo["tokenCsrf"]
    assert navegador_teste.get(EU).status_code == 200
    assert second_client.get(EU).status_code == 200


def test_sessao_ociosa_expira(navegador_teste: TestClient, novo_usuario: NovoUsuario, relogio: RelogioFalso) -> None:
    entrar(navegador_teste, novo_usuario())
    relogio.avancar(minutes=29)
    assert navegador_teste.get(EU).status_code == 200
    relogio.avancar(minutes=31)
    assert navegador_teste.get(EU).status_code == 401


def test_atividade_mantem_a_sessao_mas_o_prazo_maximo_vence(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, relogio: RelogioFalso
) -> None:
    entrar(navegador_teste, novo_usuario())
    for _ in range(23):  # 23 x 20 min = 7 h 40 min de uso contínuo: o prazo ocioso desliza sempre
        relogio.avancar(minutes=20)
        assert navegador_teste.get(EU).status_code == 200
    relogio.avancar(minutes=15)  # 7 h 55 min
    assert navegador_teste.get(EU).status_code == 200
    relogio.avancar(minutes=10)  # 8 h 05 min: o último acesso foi há 10 min (dentro do ocioso), mas passou das 8 h
    assert navegador_teste.get(EU).status_code == 401


def test_logout_revoga_a_sessao_e_limpa_o_cookie(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    account = novo_usuario()
    sessao = entrar(navegador_teste, account)
    resposta = navegador_teste.post(SAIR, headers=cabecalhos_csrf(sessao))
    assert resposta.status_code == 204
    assert "sessao=" in resposta.headers["set-cookie"].lower()  # cookie apagado
    assert navegador_teste.get(EU).status_code == 401

    gravado = linhas(banco, "SELECT revogada_em, motivo_revogacao FROM sessoes WHERE id_usuario = :id", id=account.id)
    assert gravado[0].motivo_revogacao == "logout"
    assert gravado[0].revogada_em is not None


def test_sessao_revogada_nao_volta_com_o_cookie_antigo(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    sessao = entrar(navegador_teste, novo_usuario())
    old_cookie = navegador_teste.cookies.get("sessao")
    navegador_teste.post(SAIR, headers=cabecalhos_csrf(sessao))
    assert old_cookie
    navegador_teste.cookies.set("sessao", old_cookie)
    assert navegador_teste.get(EU).status_code == 401


def test_escritas_exigem_token_csrf(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    sessao = entrar(navegador_teste, novo_usuario())
    missing = navegador_teste.post(SAIR)
    errado = navegador_teste.post(SAIR, headers={"X-CSRF-Token": "token-errado"})
    outro = navegador_teste.post(SAIR, headers={"X-CSRF-Token": login_other_csrf(navegador_teste, novo_usuario)})
    for resposta in (missing, errado, outro):
        assert resposta.status_code == 403
        assert resposta.json()["erro"]["codigo"] == "csrf_invalido"
    assert navegador_teste.get(EU).status_code == 200  # a sessão continua de pé
    assert navegador_teste.post(SAIR, headers=cabecalhos_csrf(sessao)).status_code == 204


def login_other_csrf(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> str:
    """CSRF de OUTRA sessão: não vale para esta."""
    outro = TestClient(navegador_teste.app, base_url="http://testserver", headers={"Origin": "http://testserver"})
    return str(entrar(outro, novo_usuario())["tokenCsrf"])


def test_escritas_exigem_origem_exata_mesmo_com_sessao_valida(
    navegador_teste: TestClient, novo_usuario: NovoUsuario
) -> None:
    sessao = entrar(navegador_teste, novo_usuario())
    navegador_teste.headers.pop("Origin")
    resposta = navegador_teste.post(SAIR, headers=cabecalhos_csrf(sessao))
    assert resposta.status_code == 403
    assert resposta.json()["erro"]["codigo"] == "origem_obrigatoria"
    resposta = navegador_teste.post(SAIR, headers={**cabecalhos_csrf(sessao), "Origin": "http://evil.example"})
    assert resposta.json()["erro"]["codigo"] == "origem_nao_permitida"


def test_leituras_nao_exigem_csrf(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    entrar(navegador_teste, novo_usuario())
    assert navegador_teste.get(EU).status_code == 200


def test_desativar_usuario_derruba_a_sessao_aberta_na_hora(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    account = novo_usuario()
    entrar(navegador_teste, account)
    assert navegador_teste.get(EU).status_code == 200
    executar(banco, "UPDATE usuarios SET ativo = false, desativado_em = now() WHERE id = :id", id=account.id)
    resposta = navegador_teste.get(EU)
    assert resposta.status_code == 401


def test_logout_e_login_sao_auditados(navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco) -> None:
    account = novo_usuario()
    sessao = entrar(navegador_teste, account)
    navegador_teste.post(SAIR, headers=cabecalhos_csrf(sessao))
    tipos = [linha.tipo_evento for linha in linhas(banco, "SELECT tipo_evento FROM eventos_auditoria ORDER BY id")]
    assert tipos == ["autenticacao.login.sucesso", "autenticacao.logout"]
