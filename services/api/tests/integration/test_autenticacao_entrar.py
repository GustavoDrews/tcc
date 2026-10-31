"""Login: cookie, anti-enumeração, limite de tentativas, Origin, rehash e auditoria."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from tcc_api.config import Configuracao
from tcc_api.main import criar_app
from tcc_api.modelos import Perfil
from tcc_api.security.senhas import HasherSenha
from tests.integration.auxiliares import executar, linhas
from tests.integration.conftest import ORIGEM, Account, Banco, RelogioFalso

NovoUsuario = Callable[..., Account]
ENTRAR = "/api/v1/autenticacao/entrar"


def _strip_request_id(corpo: dict[str, object]) -> dict[str, object]:
    erro = dict(corpo["erro"])  # type: ignore[chamada-overload]
    erro.pop("idRequisicao", None)
    return {"erro": erro}


def test_login_define_cookie_http_only_strict_e_devolve_permissoes(
    navegador_teste: TestClient, novo_usuario: NovoUsuario
) -> None:
    account = novo_usuario(perfil=Perfil.FUNCIONARIO)
    resposta = navegador_teste.post(ENTRAR, json={"usuario": account.usuario, "senha": account.senha})

    assert resposta.status_code == 200
    corpo = resposta.json()
    assert corpo["usuario"] == {
        "id": str(account.id),
        "usuario": account.usuario,
        "nomeExibicao": f"Usuário {account.usuario}",
        "perfil": "funcionario",
        "precisaTrocarSenha": False,
    }
    assert "medidores.registrar" in corpo["permissoes"]
    assert "usuarios.gerenciar" not in corpo["permissoes"]
    assert corpo["tokenCsrf"]
    assert account.senha not in resposta.text
    assert "passwordHash" not in resposta.text
    assert "$argon2" not in resposta.text

    cookie = resposta.headers["set-cookie"].lower()
    assert cookie.startswith("sessao=")
    assert "httponly" in cookie
    assert "samesite=strict" in cookie
    assert "path=/" in cookie
    assert "domain=" not in cookie
    assert resposta.headers["cache-control"] == "no-store"


def test_cookie_de_producao_e_seguro_preso_ao_host_e_com_prefixo(
    banco: Banco, novo_usuario: NovoUsuario, hasher: HasherSenha, tmp_path: Path
) -> None:
    key_file = tmp_path / "relayer_key"
    key_file.write_text("0x" + "ab" * 32)
    account = novo_usuario(perfil=Perfil.ADMINISTRADOR)
    configuracao = Configuracao(
        ambiente="producao",
        url_banco=banco.url_app,  # type: ignore[arg-type]
        url_rpc="http://rpc-gateway:8080",
        endereco_registro_energia="0x5FbDB2315678afecb367f032d93F642f64180aa3",
        chave_privada_relayer_arquivo=key_file,
        origens_permitidas="https://distribuidora.exemplo.test",
        argon2_custo_tempo=1,
        argon2_memoria_kib=8,
        argon2_paralelismo=1,
    )
    app = criar_app(configuracao)
    with TestClient(
        app, base_url="https://distribuidora.exemplo.test", headers={"Origin": "https://distribuidora.exemplo.test"}
    ) as prod:
        resposta = prod.post(ENTRAR, json={"usuario": account.usuario, "senha": account.senha})
    assert resposta.status_code == 200
    cookie = resposta.headers["set-cookie"]
    assert cookie.startswith("__Host-sessao=")
    lowered = cookie.lower()
    assert "secure" in lowered
    assert "httponly" in lowered
    assert "samesite=strict" in lowered
    assert "path=/" in lowered
    assert "domain=" not in lowered


def test_so_o_hash_do_token_de_sessao_e_gravado(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    account = novo_usuario()
    resposta = navegador_teste.post(ENTRAR, json={"usuario": account.usuario, "senha": account.senha})
    token = navegador_teste.cookies.get("sessao")
    assert token
    assert resposta.status_code == 200

    gravado = linhas(banco, "SELECT hash_token, ip, user_agent FROM sessoes WHERE id_usuario = :id", id=account.id)
    assert len(gravado) == 1
    assert bytes(gravado[0].hash_token) == hashlib.sha256(token.encode()).digest()
    assert token.encode() not in bytes(gravado[0].hash_token)


def test_senha_errada_e_usuario_inexistente_parecem_iguais(
    navegador_teste: TestClient, novo_usuario: NovoUsuario
) -> None:
    account = novo_usuario()
    errado = navegador_teste.post(ENTRAR, json={"usuario": account.usuario, "senha": "senha-errada-123456"})
    ghost = navegador_teste.post(ENTRAR, json={"usuario": "ninguem-por-aqui", "senha": "senha-errada-123456"})

    assert errado.status_code == ghost.status_code == 401
    assert _strip_request_id(errado.json()) == _strip_request_id(ghost.json())
    assert errado.json()["erro"]["codigo"] == "credenciais_invalidas"
    assert "set-cookie" not in errado.headers
    assert "set-cookie" not in ghost.headers


def test_usuario_desativado_recebe_o_mesmo_erro_generico(
    navegador_teste: TestClient, novo_usuario: NovoUsuario
) -> None:
    account = novo_usuario(ativo=False)
    resposta = navegador_teste.post(ENTRAR, json={"usuario": account.usuario, "senha": account.senha})
    assert resposta.status_code == 401
    assert resposta.json()["erro"]["codigo"] == "credenciais_invalidas"


def test_usuario_ignora_caixa_e_espacos(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    account = novo_usuario(usuario="maria.silva")
    resposta = navegador_teste.post(ENTRAR, json={"usuario": "  Maria.Silva ", "senha": account.senha})
    assert resposta.status_code == 200


def test_login_exige_a_origem_exata(navegador_cru: TestClient, novo_usuario: NovoUsuario) -> None:
    account = novo_usuario()
    payload = {"usuario": account.usuario, "senha": account.senha}
    missing = navegador_cru.post(ENTRAR, json=payload)
    outro = navegador_cru.post(ENTRAR, json=payload, headers={"Origin": "http://evil.example"})
    cross_site = navegador_cru.post(ENTRAR, json=payload, headers={"Origin": ORIGEM, "Sec-Fetch-Site": "cross-site"})
    same_origin = navegador_cru.post(ENTRAR, json=payload, headers={"Origin": ORIGEM, "Sec-Fetch-Site": "same-origin"})

    assert (missing.status_code, missing.json()["erro"]["codigo"]) == (403, "origem_obrigatoria")
    assert (outro.status_code, outro.json()["erro"]["codigo"]) == (403, "origem_nao_permitida")
    assert (cross_site.status_code, cross_site.json()["erro"]["codigo"]) == (403, "origem_nao_permitida")
    assert same_origin.status_code == 200


def test_tentativas_sao_limitadas_mesmo_com_a_senha_certa_depois(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, relogio: RelogioFalso
) -> None:
    account = novo_usuario()
    for _ in range(5):
        assert (
            navegador_teste.post(ENTRAR, json={"usuario": account.usuario, "senha": "errada-errada-12"}).status_code
            == 401
        )

    bloqueado = navegador_teste.post(ENTRAR, json={"usuario": account.usuario, "senha": account.senha})
    assert bloqueado.status_code == 429
    assert bloqueado.json()["erro"]["codigo"] == "tentativas_demais"
    assert bloqueado.headers["retry-after"] == str(15 * 60)

    relogio.avancar(minutes=16)  # a janela passou
    assert navegador_teste.post(ENTRAR, json={"usuario": account.usuario, "senha": account.senha}).status_code == 200


def test_usuarios_inexistentes_sao_limitados_como_os_reais(navegador_teste: TestClient) -> None:
    for _ in range(5):
        assert (
            navegador_teste.post(ENTRAR, json={"usuario": "fantasma", "senha": "errada-errada-12"}).status_code == 401
        )
    resposta = navegador_teste.post(ENTRAR, json={"usuario": "fantasma", "senha": "errada-errada-12"})
    assert resposta.status_code == 429
    assert resposta.json()["erro"]["codigo"] == "tentativas_demais"


def test_um_ip_nao_testa_usuarios_sem_limite(banco: Banco, novo_usuario: NovoUsuario, relogio: RelogioFalso) -> None:
    configuracao = Configuracao(
        ambiente="teste",
        url_banco=banco.url_app,  # type: ignore[arg-type]
        url_rpc="http://127.0.0.1:1",
        endereco_registro_energia="0x5FbDB2315678afecb367f032d93F642f64180aa3",
        origens_permitidas=ORIGEM,
        cookie_seguro=False,
        login_max_falhas_ip=4,
        argon2_custo_tempo=1,
        argon2_memoria_kib=8,
        argon2_paralelismo=1,
    )
    app = criar_app(configuracao)
    app.state.relogio = relogio
    real = novo_usuario()
    with TestClient(app, base_url=ORIGEM, headers={"Origin": ORIGEM}) as navegador_teste:
        for index in range(4):
            assert (
                navegador_teste.post(ENTRAR, json={"usuario": f"alvo-{index}", "senha": "errada-errada-12"}).status_code
                == 401
            )
        # O IP estourou o limite: até o usuário real, com a senha certa, espera a janela passar.
        assert navegador_teste.post(ENTRAR, json={"usuario": real.usuario, "senha": real.senha}).status_code == 429


def test_hash_antigo_e_atualizado_no_login(banco: Banco, novo_usuario: NovoUsuario, relogio: RelogioFalso) -> None:
    weak = HasherSenha(custo_tempo=1, memoria_kib=8, paralelismo=1)
    account = novo_usuario(hash_senha=weak.hash("senha-de-teste-1234"))
    configuracao = Configuracao(
        ambiente="teste",
        url_banco=banco.url_app,  # type: ignore[arg-type]
        url_rpc="http://127.0.0.1:1",
        endereco_registro_energia="0x5FbDB2315678afecb367f032d93F642f64180aa3",
        origens_permitidas=ORIGEM,
        cookie_seguro=False,
        argon2_custo_tempo=2,
        argon2_memoria_kib=16,
        argon2_paralelismo=1,
    )
    app = criar_app(configuracao)
    app.state.relogio = relogio
    with TestClient(app, base_url=ORIGEM, headers={"Origin": ORIGEM}) as navegador_teste:
        assert (
            navegador_teste.post(ENTRAR, json={"usuario": account.usuario, "senha": account.senha}).status_code == 200
        )
    gravado = linhas(banco, "SELECT hash_senha FROM usuarios WHERE id = :id", id=account.id)[0].hash_senha
    assert "m=16,t=2" in gravado


def test_erros_de_validacao_nunca_repetem_a_senha(navegador_teste: TestClient) -> None:
    secret = "S" * 300
    resposta = navegador_teste.post(ENTRAR, json={"usuario": "alguem", "senha": secret})
    assert resposta.status_code == 422
    assert secret not in resposta.text
    assert resposta.json()["erro"]["codigo"] == "erro_validacao"
    assert "input" not in json.dumps(resposta.json())


def test_campos_inesperados_sao_recusados(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    account = novo_usuario()
    resposta = navegador_teste.post(
        ENTRAR, json={"usuario": account.usuario, "senha": account.senha, "perfil": "administrador"}
    )
    assert resposta.status_code == 422


def test_eventos_de_login_sao_auditados_sem_segredos(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    account = novo_usuario()
    navegador_teste.post(ENTRAR, json={"usuario": account.usuario, "senha": "errada-errada-12"})
    navegador_teste.post(ENTRAR, json={"usuario": "fantasma", "senha": "errada-errada-12"})
    navegador_teste.post(ENTRAR, json={"usuario": account.usuario, "senha": account.senha})

    eventos = linhas(
        banco, "SELECT tipo_evento, resultado, id_usuario_ator, ip, detalhes FROM eventos_auditoria ORDER BY id"
    )
    assert [(evento.tipo_evento, evento.resultado) for evento in eventos] == [
        ("autenticacao.login.falha", "falha"),
        ("autenticacao.login.falha", "falha"),
        ("autenticacao.login.sucesso", "sucesso"),
    ]
    assert eventos[0].id_usuario_ator == account.id
    assert eventos[1].id_usuario_ator is None
    assert "hash_usuario" in eventos[1].detalhes  # nome de usuário só como hash
    dump = json.dumps([dict(evento._mapping) for evento in eventos], default=str)
    for secret in (account.senha, "errada-errada-12", "fantasma", "$argon2"):
        assert secret not in dump


def test_login_bloqueado_vai_para_a_auditoria(navegador_teste: TestClient, banco: Banco) -> None:
    for _ in range(6):
        navegador_teste.post(ENTRAR, json={"usuario": "fantasma", "senha": "errada-errada-12"})
    bloqueado = linhas(
        banco, "SELECT resultado FROM eventos_auditoria WHERE tipo_evento = 'autenticacao.login.bloqueado'"
    )
    assert [linha.resultado for linha in bloqueado] == ["negado"]


def test_login_falho_fica_registrado_mesmo_com_a_requisicao_falhando(navegador_teste: TestClient, banco: Banco) -> None:
    navegador_teste.post(ENTRAR, json={"usuario": "fantasma", "senha": "errada-errada-12"})
    assert linhas(banco, "SELECT count(*) AS n FROM tentativas_limitadas")[0].n == 2  # par usuário+IP e IP
    executar(banco, "DELETE FROM tentativas_limitadas")


@pytest.mark.parametrize("caminho", ["/api/v1/autenticacao/entrar"])
def test_respostas_de_login_nunca_vao_para_cache(navegador_teste: TestClient, caminho: str) -> None:
    assert navegador_teste.post(caminho, json={"usuario": "x", "senha": "y"}).headers["cache-control"] == "no-store"
