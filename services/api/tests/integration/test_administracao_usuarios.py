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

from tcc_api.dependencias import ContextoAutenticacao
from tcc_api.erros import ErroApi
from tcc_api.esquemas import UsuarioAlteracao
from tcc_api.modelos import Perfil, Usuario
from tcc_api.security.rbac import permissoes_de
from tcc_api.services import usuarios as servico_usuarios
from tests.integration.auxiliares import cabecalhos_csrf, entrar, executar, linhas, novo_navegador
from tests.integration.conftest import Account, Banco

NovoUsuario = Callable[..., Account]
ENTRAR = "/api/v1/autenticacao/entrar"
EU = "/api/v1/autenticacao/eu"


def _administrador(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> tuple[Account, dict[str, str]]:
    account = novo_usuario(perfil=Perfil.ADMINISTRADOR)
    return account, cabecalhos_csrf(entrar(navegador_teste, account))


def _criar(
    navegador_teste: TestClient, headers: dict[str, str], perfil: str = "funcionario", usuario: str = "novo.usuario"
) -> dict:
    resposta = navegador_teste.post(
        "/api/v1/usuarios",
        json={"usuario": usuario, "nomeExibicao": "Novo Usuário", "perfil": perfil},
        headers=headers,
    )
    assert resposta.status_code == 201, resposta.text
    corpo: dict = resposta.json()
    return corpo


def test_administrador_cria_usuario_com_senha_provisoria_de_uso_unico(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    administrador, headers = _administrador(navegador_teste, novo_usuario)
    corpo = _criar(navegador_teste, headers, perfil="gerente")

    assert corpo["usuario"]["perfil"] == "gerente"
    assert corpo["usuario"]["precisaTrocarSenha"] is True
    assert corpo["usuario"]["ativo"] is True
    assert corpo["usuario"]["criadoPor"] == str(administrador.id)
    provisoria = corpo["senhaProvisoria"]
    assert len(provisoria) >= 12

    gravado = linhas(banco, "SELECT hash_senha FROM usuarios WHERE usuario = 'novo.usuario'")[0].hash_senha
    assert gravado.startswith("$argon2id$")
    assert provisoria not in gravado
    assert provisoria not in str(
        linhas(banco, "SELECT detalhes FROM eventos_auditoria WHERE tipo_evento = 'usuario.criado'")
    )
    # A senha provisória não é recuperável depois: nem na lista nem no detalhe.
    listados = navegador_teste.get("/api/v1/usuarios").text
    assert provisoria not in listados
    assert "passwordHash" not in listados
    assert "hash_senha" not in listados


def test_usuario_novo_troca_a_senha_provisoria_antes_de_tudo(
    navegador_teste: TestClient, novo_usuario: NovoUsuario
) -> None:
    _, headers = _administrador(navegador_teste, novo_usuario)
    corpo = _criar(navegador_teste, headers, perfil="administrador")
    outro = novo_navegador(navegador_teste)
    sessao = outro.post(ENTRAR, json={"usuario": "novo.usuario", "senha": corpo["senhaProvisoria"]})
    assert sessao.status_code == 200
    assert sessao.json()["usuario"]["precisaTrocarSenha"] is True

    bloqueado = outro.get("/api/v1/usuarios")  # mesmo sendo administrador
    assert bloqueado.status_code == 403
    assert bloqueado.json()["erro"]["codigo"] == "troca_senha_obrigatoria"
    assert outro.get(EU).status_code == 200  # as rotas de /autenticado continuam abertas

    changed = outro.post(
        "/api/v1/autenticacao/trocar-senha",
        json={"senhaAtual": corpo["senhaProvisoria"], "novaSenha": "senha-definitiva-bem-longa"},
        headers=cabecalhos_csrf(sessao.json()),
    )
    assert changed.status_code == 204
    assert outro.get("/api/v1/usuarios").status_code == 200


def test_usuarios_sao_normalizados_unicos_e_validos(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    _, headers = _administrador(navegador_teste, novo_usuario)
    criada = _criar(navegador_teste, headers, usuario="  Maria.Souza ")
    assert criada["usuario"]["usuario"] == "maria.souza"

    duplicate = navegador_teste.post(
        "/api/v1/usuarios",
        json={"usuario": "MARIA.SOUZA", "nomeExibicao": "Outra", "perfil": "funcionario"},
        headers=headers,
    )
    assert (duplicate.status_code, duplicate.json()["erro"]["codigo"]) == (409, "usuario_em_uso")

    for invalid in ("ab", "com espaço", "-comeca-mal", "x" * 65, "acentuação"):
        resposta = navegador_teste.post(
            "/api/v1/usuarios", json={"usuario": invalid, "nomeExibicao": "X", "perfil": "funcionario"}, headers=headers
        )
        assert resposta.status_code == 422, invalid
    bad_role = navegador_teste.post(
        "/api/v1/usuarios",
        json={"usuario": "valido.nome", "nomeExibicao": "X", "perfil": "superusuario"},
        headers=headers,
    )
    assert bad_role.status_code == 422


@pytest.mark.parametrize(
    "extras",
    [
        {"ativo": False},
        {"precisaTrocarSenha": False},
        {"passwordHash": "$argon2id$x"},
        {"senha": "senha-escolhida-pelo-cliente"},
        {"id": str(uuid.uuid4())},
        {"criadoPor": str(uuid.uuid4())},
    ],
)
def test_atribuicao_em_massa_e_recusada_na_criacao(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, extras: dict
) -> None:
    _, headers = _administrador(navegador_teste, novo_usuario)
    payload = {"usuario": "alguem.novo", "nomeExibicao": "Alguém", "perfil": "funcionario", **extras}
    assert navegador_teste.post("/api/v1/usuarios", json=payload, headers=headers).status_code == 422


def test_listagem_filtra_e_pagina(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    _, headers = _administrador(navegador_teste, novo_usuario)
    novo_usuario(perfil=Perfil.GERENTE)
    novo_usuario(perfil=Perfil.FUNCIONARIO)
    novo_usuario(perfil=Perfil.FUNCIONARIO, ativo=False)

    everyone = navegador_teste.get("/api/v1/usuarios").json()
    assert len(everyone) == 4
    assert {
        usuario["perfil"]
        for usuario in navegador_teste.get("/api/v1/usuarios", params={"perfil": "funcionario"}).json()
    } == {"funcionario"}
    inactive = navegador_teste.get("/api/v1/usuarios", params={"ativo": "false"}).json()
    assert len(inactive) == 1
    assert inactive[0]["ativo"] is False
    assert len(navegador_teste.get("/api/v1/usuarios", params={"limite": 2}).json()) == 2
    assert len(navegador_teste.get("/api/v1/usuarios", params={"limite": 2, "deslocamento": 3}).json()) == 1
    assert navegador_teste.get("/api/v1/usuarios", params={"limite": 0}).status_code == 422
    assert navegador_teste.get("/api/v1/usuarios", params={"limite": 501}).status_code == 422
    assert headers  # sessão de administrador válida


def test_usuario_desconhecido_e_404_e_id_malformado_e_422(
    navegador_teste: TestClient, novo_usuario: NovoUsuario
) -> None:
    _administrador(navegador_teste, novo_usuario)
    assert navegador_teste.get(f"/api/v1/usuarios/{uuid.uuid4()}").status_code == 404
    assert navegador_teste.get("/api/v1/usuarios/nao-e-uuid").status_code == 422


def test_mudar_perfil_derruba_as_sessoes_do_alvo_e_e_auditado(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    _, headers = _administrador(navegador_teste, novo_usuario)
    funcionario = novo_usuario(perfil=Perfil.FUNCIONARIO)
    outro = novo_navegador(navegador_teste)
    entrar(outro, funcionario)
    assert outro.get(EU).status_code == 200

    resposta = navegador_teste.patch(f"/api/v1/usuarios/{funcionario.id}", json={"perfil": "gerente"}, headers=headers)
    assert resposta.status_code == 200
    assert resposta.json()["perfil"] == "gerente"
    assert outro.get(EU).status_code == 401  # a sessão antiga não leva o perfil novo escondido

    relogged = novo_navegador(navegador_teste)
    assert "cobrancas.cancelar" in entrar(relogged, funcionario)["permissoes"]
    evento = linhas(
        banco, "SELECT detalhes, id_alvo FROM eventos_auditoria WHERE tipo_evento = 'usuario.perfil_alterado'"
    )[0]
    assert evento.detalhes == {"perfil_anterior": "funcionario", "perfil_novo": "gerente", "sessoes_revogadas": 1}
    assert evento.id_alvo == str(funcionario.id)


def test_ninguem_muda_o_proprio_perfil(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    administrador, headers = _administrador(navegador_teste, novo_usuario)
    resposta = navegador_teste.patch(
        f"/api/v1/usuarios/{administrador.id}", json={"perfil": "funcionario"}, headers=headers
    )
    assert resposta.status_code == 403
    assert resposta.json()["erro"]["codigo"] == "nao_pode_alterar_a_si_mesmo"
    assert navegador_teste.get(EU).json()["usuario"]["perfil"] == "administrador"


def test_mudar_so_o_nome_de_exibicao_mantem_as_sessoes(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    _, headers = _administrador(navegador_teste, novo_usuario)
    funcionario = novo_usuario()
    outro = novo_navegador(navegador_teste)
    entrar(outro, funcionario)
    resposta = navegador_teste.patch(
        f"/api/v1/usuarios/{funcionario.id}", json={"nomeExibicao": "Nome Novo"}, headers=headers
    )
    assert resposta.status_code == 200
    assert resposta.json()["nomeExibicao"] == "Nome Novo"
    assert outro.get(EU).status_code == 200


def test_patch_exige_mudanca_e_recusa_campo_desconhecido(
    navegador_teste: TestClient, novo_usuario: NovoUsuario
) -> None:
    _, headers = _administrador(navegador_teste, novo_usuario)
    funcionario = novo_usuario()
    caminho = f"/api/v1/usuarios/{funcionario.id}"
    assert navegador_teste.patch(caminho, json={}, headers=headers).status_code == 422
    for extras in (
        {"ativo": False},
        {"precisaTrocarSenha": False},
        {"usuario": "outro.nome"},
        {"passwordHash": "x"},
    ):
        assert navegador_teste.patch(caminho, json={"perfil": "gerente", **extras}, headers=headers).status_code == 422
    assert navegador_teste.patch(caminho, json={"perfil": "root"}, headers=headers).status_code == 422


def test_desativacao_encerra_sessoes_bloqueia_login_e_e_reversivel(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    _, headers = _administrador(navegador_teste, novo_usuario)
    funcionario = novo_usuario()
    outro = novo_navegador(navegador_teste)
    entrar(outro, funcionario)

    resposta = navegador_teste.post(f"/api/v1/usuarios/{funcionario.id}/desativar", headers=headers)
    assert resposta.status_code == 200
    assert resposta.json()["ativo"] is False
    assert resposta.json()["desativadoEm"] is not None
    assert outro.get(EU).status_code == 401  # a sessão aberta cai na hora

    de_novo = novo_navegador(navegador_teste).post(
        ENTRAR, json={"usuario": funcionario.usuario, "senha": funcionario.senha}
    )
    assert (de_novo.status_code, de_novo.json()["erro"]["codigo"]) == (401, "credenciais_invalidas")

    conflict = navegador_teste.post(f"/api/v1/usuarios/{funcionario.id}/desativar", headers=headers)
    assert (conflict.status_code, conflict.json()["erro"]["codigo"]) == (409, "ja_inativo")

    restored = navegador_teste.post(f"/api/v1/usuarios/{funcionario.id}/reativar", headers=headers)
    assert restored.status_code == 200
    assert restored.json()["ativo"] is True
    assert (
        novo_navegador(navegador_teste)
        .post(ENTRAR, json={"usuario": funcionario.usuario, "senha": funcionario.senha})
        .status_code
        == 200
    )
    assert navegador_teste.post(f"/api/v1/usuarios/{funcionario.id}/reativar", headers=headers).status_code == 409

    kinds = [
        linha.tipo_evento
        for linha in linhas(banco, "SELECT tipo_evento FROM eventos_auditoria WHERE tipo_alvo = 'usuario' ORDER BY id")
    ]
    assert kinds == ["usuario.desativado", "usuario.reativado"]


def test_ninguem_se_desativa(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    administrador, headers = _administrador(navegador_teste, novo_usuario)
    resposta = navegador_teste.post(f"/api/v1/usuarios/{administrador.id}/desativar", headers=headers)
    assert (resposta.status_code, resposta.json()["erro"]["codigo"]) == (403, "nao_pode_alterar_a_si_mesmo")
    assert navegador_teste.get(EU).status_code == 200


def _service_context(
    banco: Banco, navegador_teste: TestClient, actor_id: uuid.UUID
) -> tuple[Session, Request, ContextoAutenticacao]:
    """Chama o serviço direto, com um ator que NÃO é o alvo, para exercitar a trava do último administrador."""
    db = Session(create_engine(banco.url_app))
    ator = db.get(Usuario, actor_id)
    assert ator is not None
    requisicao = Request(
        {"type": "http", "method": "POST", "path": "/", "headers": [], "app": navegador_teste.app, "query_string": b""}
    )
    context = ContextoAutenticacao(
        usuario=ator,
        sessao=None,  # type: ignore[arg-type]
        token="x",
        permissoes=permissoes_de(ator.perfil),
        token_csrf="x",
    )
    return db, requisicao, context


def test_ultimo_administrador_ativo_nao_e_desativado_nem_rebaixado(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    only_admin = novo_usuario(perfil=Perfil.ADMINISTRADOR)
    gerente = novo_usuario(perfil=Perfil.GERENTE)  # ator qualquer que não seja o alvo
    db, requisicao, context = _service_context(banco, navegador_teste, gerente.id)
    alvo = db.get(Usuario, only_admin.id)
    assert alvo is not None
    with pytest.raises(ErroApi) as erro:
        servico_usuarios.desativar_usuario(requisicao, db, context, alvo)
    assert erro.value.code == "ultimo_administrador"
    with pytest.raises(ErroApi) as erro:
        servico_usuarios.atualizar_usuario(requisicao, db, context, alvo, UsuarioAlteracao(perfil=Perfil.GERENTE))
    assert erro.value.code == "ultimo_administrador"
    db.rollback()
    assert linhas(banco, "SELECT ativo, perfil FROM usuarios WHERE id = :id", id=only_admin.id)[0].ativo is True


def test_administrador_pode_ser_rebaixado_se_houver_outro_ativo(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    primeiro = novo_usuario(perfil=Perfil.ADMINISTRADOR)
    segundo = novo_usuario(perfil=Perfil.ADMINISTRADOR)
    db, requisicao, context = _service_context(banco, navegador_teste, primeiro.id)
    alvo = db.get(Usuario, segundo.id)
    assert alvo is not None
    servico_usuarios.atualizar_usuario(requisicao, db, context, alvo, UsuarioAlteracao(perfil=Perfil.GERENTE))
    assert linhas(banco, "SELECT perfil FROM usuarios WHERE id = :id", id=segundo.id)[0].perfil == "gerente"
    db.close()


def test_redefinir_senha_obriga_troca_e_derruba_sessoes(navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
    _, headers = _administrador(navegador_teste, novo_usuario)
    funcionario = novo_usuario()
    outro = novo_navegador(navegador_teste)
    entrar(outro, funcionario)

    resposta = navegador_teste.post(f"/api/v1/usuarios/{funcionario.id}/redefinir-senha", headers=headers)
    assert resposta.status_code == 200
    provisoria = resposta.json()["senhaProvisoria"]
    assert outro.get(EU).status_code == 401
    assert (
        novo_navegador(navegador_teste)
        .post(ENTRAR, json={"usuario": funcionario.usuario, "senha": funcionario.senha})
        .status_code
        == 401
    )
    novo = novo_navegador(navegador_teste).post(ENTRAR, json={"usuario": funcionario.usuario, "senha": provisoria})
    assert novo.status_code == 200
    assert novo.json()["usuario"]["precisaTrocarSenha"] is True


def test_ninguem_redefine_a_propria_senha_pela_rota_de_administracao(
    navegador_teste: TestClient, novo_usuario: NovoUsuario
) -> None:
    administrador, headers = _administrador(navegador_teste, novo_usuario)
    resposta = navegador_teste.post(f"/api/v1/usuarios/{administrador.id}/redefinir-senha", headers=headers)
    assert (resposta.status_code, resposta.json()["erro"]["codigo"]) == (403, "nao_pode_alterar_a_si_mesmo")


def test_sessoes_podem_ser_listadas_e_revogadas_uma_a_uma_ou_todas(
    navegador_teste: TestClient, novo_usuario: NovoUsuario
) -> None:
    _, headers = _administrador(navegador_teste, novo_usuario)
    funcionario = novo_usuario()
    primeiro, segundo = novo_navegador(navegador_teste), novo_navegador(navegador_teste)
    entrar(primeiro, funcionario)
    entrar(segundo, funcionario)

    listados = navegador_teste.get(f"/api/v1/usuarios/{funcionario.id}/sessoes").json()
    assert len(listados) == 2
    assert all(item["revogadaEm"] is None for item in listados)
    assert "tokenHash" not in navegador_teste.get(f"/api/v1/usuarios/{funcionario.id}/sessoes").text

    um = navegador_teste.delete(f"/api/v1/sessoes/{listados[0]['id']}", headers=headers)
    assert um.status_code == 204
    assert [primeiro.get(EU).status_code, segundo.get(EU).status_code].count(401) == 1
    assert len(navegador_teste.get(f"/api/v1/usuarios/{funcionario.id}/sessoes").json()) == 1
    assert (
        len(
            navegador_teste.get(
                f"/api/v1/usuarios/{funcionario.id}/sessoes", params={"incluirRevogadas": "true"}
            ).json()
        )
        == 2
    )

    tudo = navegador_teste.delete(f"/api/v1/usuarios/{funcionario.id}/sessoes", headers=headers)
    assert tudo.status_code == 200
    assert tudo.json() == {"revogadas": 1}
    assert primeiro.get(EU).status_code == 401
    assert segundo.get(EU).status_code == 401

    assert navegador_teste.delete(f"/api/v1/sessoes/{uuid.uuid4()}", headers=headers).status_code == 404
    assert navegador_teste.get(f"/api/v1/usuarios/{uuid.uuid4()}/sessoes").status_code == 404


def test_tentativas_de_escalada_por_nao_administradores_falham(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    funcionario = novo_usuario(perfil=Perfil.FUNCIONARIO)
    gerente = novo_usuario(perfil=Perfil.GERENTE)
    vitima = novo_usuario(perfil=Perfil.FUNCIONARIO)
    for ator in (funcionario, gerente):
        navegador = novo_navegador(navegador_teste)
        headers = cabecalhos_csrf(entrar(navegador, ator))
        attempts = [
            navegador.patch(f"/api/v1/usuarios/{ator.id}", json={"perfil": "administrador"}, headers=headers),
            navegador.post(
                "/api/v1/usuarios",
                json={"usuario": "backdoor", "nomeExibicao": "X", "perfil": "administrador"},
                headers=headers,
            ),
            navegador.post(f"/api/v1/usuarios/{vitima.id}/redefinir-senha", headers=headers),
            navegador.post(f"/api/v1/usuarios/{vitima.id}/desativar", headers=headers),
            navegador.get("/api/v1/usuarios"),
        ]
        assert [resposta.status_code for resposta in attempts] == [403] * 5, ator.perfil
    assert (
        linhas(banco, "SELECT count(*) AS n FROM usuarios")[0].n == 3
    )  # as tentativas não criaram nem mudaram ninguém
    assert linhas(banco, "SELECT count(*) AS n FROM usuarios WHERE perfil = 'administrador'")[0].n == 0


def test_tentativas_negadas_sao_auditadas_sem_o_corpo(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    funcionario = novo_usuario(perfil=Perfil.FUNCIONARIO)
    headers = cabecalhos_csrf(entrar(navegador_teste, funcionario))
    navegador_teste.post(
        "/api/v1/usuarios",
        json={"usuario": "backdoor", "nomeExibicao": "X", "perfil": "administrador", "senha": "tentativa-secreta-1"},
        headers=headers,
    )
    negado = linhas(
        banco, "SELECT id_usuario_ator, detalhes FROM eventos_auditoria WHERE tipo_evento = 'autorizacao.negada'"
    )
    assert len(negado) == 1
    assert negado[0].id_usuario_ator == funcionario.id
    assert negado[0].detalhes == {"permissao": "usuarios.gerenciar", "metodo": "POST", "caminho": "/api/v1/usuarios"}
    assert "tentativa-secreta" not in str(negado[0].detalhes)
    assert linhas(banco, "SELECT count(*) AS n FROM usuarios WHERE usuario = 'backdoor'")[0].n == 0


def test_administrador_desativado_nao_usa_sessao_antiga(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    administrador, _ = _administrador(navegador_teste, novo_usuario)
    executar(
        banco,
        "UPDATE usuarios SET ativo = false, desativado_em = :agora WHERE id = :id",
        id=administrador.id,
        agora=datetime.now(UTC),
    )
    assert navegador_teste.get("/api/v1/usuarios").status_code == 401
