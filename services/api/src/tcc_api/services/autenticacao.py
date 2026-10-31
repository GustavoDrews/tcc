"""Regras de login, logout e troca de senha. Os endpoints só chamam estas funções."""

from __future__ import annotations

from fastapi import Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from tcc_api.auditoria import adicionar_auditoria, hash_usuario, registrar_auditoria
from tcc_api.dependencias import ContextoAutenticacao, agora_de
from tcc_api.erros import ErroApi
from tcc_api.esquemas import SessaoSaida, UsuarioSaida
from tcc_api.modelos import ResultadoAuditoria, Usuario
from tcc_api.security.limite_tentativas import LimiteLogin
from tcc_api.security.rbac import permissoes_de
from tcc_api.security.requisicao import exigir_origem, ip_cliente
from tcc_api.security.senhas import HasherSenha, problemas_politica_senha
from tcc_api.security.sessoes import (
    criar_sessao,
    revogar_sessao,
    revogar_sessoes_usuario,
    token_csrf_de,
)


def sessao_saida(autenticado: ContextoAutenticacao) -> SessaoSaida:
    return SessaoSaida(
        usuario=UsuarioSaida.model_validate(autenticado.usuario),
        permissoes=sorted(permissao.value for permissao in autenticado.permissoes),
        token_csrf=autenticado.token_csrf,
        expira_inatividade_em=autenticado.sessao.expira_inatividade_em,
        expira_em=autenticado.sessao.expira_em,
    )


def normalizar_usuario(bruto: str) -> str:
    return bruto.strip().lower()


def entrar(requisicao: Request, resposta: Response, db: Session, usuario_bruto: str, senha: str) -> SessaoSaida:
    configuracao = requisicao.app.state.configuracao
    hasher: HasherSenha = requisicao.app.state.hasher
    limite_login: LimiteLogin = requisicao.app.state.limite_login
    exigir_origem(requisicao, configuracao)

    agora = agora_de(requisicao)
    ip = ip_cliente(requisicao, configuracao.saltos_proxy_confiaveis)
    nome_usuario = normalizar_usuario(usuario_bruto)

    # Confere o limite antes do Argon2, para quem estourou as tentativas não gastar CPU do servidor.
    if limite_login.is_login_bloqueado(db, agora, nome_usuario, ip):
        registrar_auditoria(
            requisicao,
            tipo_evento="autenticacao.login.bloqueado",
            resultado=ResultadoAuditoria.NEGADO,
            detalhes={"hash_usuario": hash_usuario(nome_usuario)},
        )
        raise ErroApi(
            429,
            "tentativas_demais",
            "Muitas tentativas. Tente novamente mais tarde.",
            headers={"Retry-After": str(limite_login.janela_segundos)},
        )

    usuario = db.scalar(select(Usuario).where(Usuario.usuario == nome_usuario))
    if usuario is None:
        hasher.verificar_ficticio(senha)
        senha_ok = False
    else:
        # A senha é conferida mesmo com o usuário desativado: o tempo e a resposta não revelam o estado da conta.
        senha_ok = hasher.verify(usuario.hash_senha, senha) and usuario.ativo

    if usuario is None or not senha_ok:
        limite_login.registrar_falha_login(db, agora, nome_usuario, ip)
        db.commit()
        registrar_auditoria(
            requisicao,
            tipo_evento="autenticacao.login.falha",
            resultado=ResultadoAuditoria.FALHA,
            id_usuario_ator=usuario.id if usuario is not None else None,
            detalhes={
                "hash_usuario": hash_usuario(nome_usuario),
                "motivo": "inativo" if usuario and not usuario.ativo else "invalido",
            },
        )
        raise ErroApi(401, "credenciais_invalidas", "Usuário ou senha inválidos.")

    if hasher.precisa_rehash(usuario.hash_senha):
        usuario.hash_senha = hasher.hash(senha)
    usuario.ultimo_login_em = agora
    sessao, token = criar_sessao(
        db,
        usuario=usuario,
        configuracao=configuracao,
        agora=agora,
        ip=ip,
        user_agent=requisicao.headers.get("user-agent"),
    )
    adicionar_auditoria(
        db,
        requisicao,
        tipo_evento="autenticacao.login.sucesso",
        resultado=ResultadoAuditoria.SUCESSO,
        id_usuario_ator=usuario.id,
        detalhes={"id_sessao": str(sessao.id)},
    )
    db.commit()

    resposta.set_cookie(
        configuracao.nome_cookie_sessao,
        token,
        httponly=True,
        secure=configuracao.cookie_seguro,
        samesite="strict",
        path="/",
    )
    return SessaoSaida(
        usuario=UsuarioSaida.model_validate(usuario),
        permissoes=sorted(permissao.value for permissao in permissoes_de(usuario.perfil)),
        token_csrf=token_csrf_de(token),
        expira_inatividade_em=sessao.expira_inatividade_em,
        expira_em=sessao.expira_em,
    )


def sair(requisicao: Request, resposta: Response, db: Session, autenticado: ContextoAutenticacao) -> None:
    configuracao = requisicao.app.state.configuracao
    revogar_sessao(autenticado.sessao, motivo="logout", agora=agora_de(requisicao))
    adicionar_auditoria(
        db,
        requisicao,
        tipo_evento="autenticacao.logout",
        resultado=ResultadoAuditoria.SUCESSO,
        id_usuario_ator=autenticado.usuario.id,
        detalhes={"id_sessao": str(autenticado.sessao.id)},
    )
    db.commit()
    resposta.delete_cookie(
        configuracao.nome_cookie_sessao, httponly=True, secure=configuracao.cookie_seguro, samesite="strict", path="/"
    )


def trocar_senha(
    requisicao: Request, db: Session, autenticado: ContextoAutenticacao, senha_atual: str, nova_senha: str
) -> None:
    hasher: HasherSenha = requisicao.app.state.hasher
    limite_login: LimiteLogin = requisicao.app.state.limite_login
    agora = agora_de(requisicao)
    usuario = autenticado.usuario

    # Sessão roubada não vira ataque de adivinhação da senha atual.
    if limite_login.is_troca_senha_bloqueada(db, agora, usuario.id):
        raise ErroApi(
            429,
            "tentativas_demais",
            "Muitas tentativas. Tente novamente mais tarde.",
            headers={"Retry-After": str(limite_login.janela_segundos)},
        )
    if not hasher.verify(usuario.hash_senha, senha_atual):
        limite_login.registrar_falha_senha(db, agora, usuario.id)
        db.commit()
        registrar_auditoria(
            requisicao,
            tipo_evento="autenticacao.senha.falha_troca",
            resultado=ResultadoAuditoria.FALHA,
            id_usuario_ator=usuario.id,
            detalhes={"motivo": "senha_atual_invalida"},
        )
        raise ErroApi(403, "senha_atual_invalida", "Senha atual incorreta.")

    problemas = problemas_politica_senha(nova_senha, usuario.usuario)
    if nova_senha == senha_atual:
        problemas.append("A nova senha deve ser diferente da atual.")
    if problemas:
        raise ErroApi(422, "senha_fraca", problemas[0], detalhes={"problemas": problemas})

    usuario.hash_senha = hasher.hash(nova_senha)
    usuario.precisa_trocar_senha = False
    usuario.senha_alterada_em = agora
    revogadas = revogar_sessoes_usuario(
        db, usuario.id, motivo="senha_alterada", agora=agora, exceto_id_sessao=autenticado.sessao.id
    )
    adicionar_auditoria(
        db,
        requisicao,
        tipo_evento="autenticacao.senha.alterada",
        resultado=ResultadoAuditoria.SUCESSO,
        id_usuario_ator=usuario.id,
        detalhes={"sessoes_revogadas": revogadas},
    )
    db.commit()
