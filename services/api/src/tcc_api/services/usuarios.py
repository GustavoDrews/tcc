"""Administração de usuários e sessões (`usuarios.gerenciar`). Nem o administrador muda o próprio perfil ou se
desativa, e o último administrador ativo não pode ser desativado nem rebaixado (trava por linha). Mudar o perfil,
desativar ou redefinir a senha derruba as sessões do usuário.
"""

from __future__ import annotations

import secrets
import uuid

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from tcc_api.auditoria import adicionar_auditoria
from tcc_api.dependencias import ContextoAutenticacao, agora_de
from tcc_api.erros import ErroApi
from tcc_api.esquemas import UsuarioAlteracao, UsuarioNovo
from tcc_api.modelos import Perfil, ResultadoAuditoria, Sessao, Usuario
from tcc_api.security.senhas import HasherSenha
from tcc_api.security.sessoes import revogar_sessao, revogar_sessoes_usuario


def gerar_senha_provisoria() -> str:
    return secrets.token_urlsafe(12)  # 16 caracteres; atende à política e só aparece uma vez na resposta


def get_usuario_ou_404(db: Session, id_usuario: uuid.UUID) -> Usuario:
    usuario = db.get(Usuario, id_usuario)
    if usuario is None:
        raise ErroApi(404, "nao_encontrado", "Usuário não encontrado.")
    return usuario


def _proibir_a_si_mesmo(autenticado: ContextoAutenticacao, alvo: Usuario, o_que: str) -> None:
    if alvo.id == autenticado.usuario.id:
        raise ErroApi(403, "nao_pode_alterar_a_si_mesmo", f"Você não pode {o_que} da sua própria conta.")


def _garantir_nao_ultimo_administrador(db: Session, alvo: Usuario) -> None:
    """Trava as linhas dos administradores ativos e recusa se `alvo` for o único."""
    if alvo.perfil != Perfil.ADMINISTRADOR or not alvo.ativo:
        return
    ids_administradores = db.scalars(
        select(Usuario.id).where(Usuario.perfil == Perfil.ADMINISTRADOR, Usuario.ativo).with_for_update()
    ).all()
    if alvo.id in ids_administradores and len(ids_administradores) <= 1:
        raise ErroApi(
            409,
            "ultimo_administrador",
            "Este é o último administrador ativo: a conta precisa continuar ativa e administradora.",
        )


def listar_usuarios(
    db: Session, *, ativo: bool | None, perfil: Perfil | None, limite: int, deslocamento: int
) -> list[Usuario]:
    consulta = select(Usuario).order_by(Usuario.criado_em, Usuario.usuario).limit(limite).offset(deslocamento)
    if ativo is not None:
        consulta = consulta.where(Usuario.ativo == ativo)
    if perfil is not None:
        consulta = consulta.where(Usuario.perfil == perfil)
    return list(db.scalars(consulta))


def criar_usuario(
    requisicao: Request, db: Session, autenticado: ContextoAutenticacao, corpo: UsuarioNovo
) -> tuple[Usuario, str]:
    hasher: HasherSenha = requisicao.app.state.hasher
    provisoria = gerar_senha_provisoria()
    usuario = Usuario(
        usuario=corpo.usuario,
        nome_exibicao=corpo.nome_exibicao.strip(),
        perfil=corpo.perfil,
        hash_senha=hasher.hash(provisoria),
        precisa_trocar_senha=True,
        ativo=True,
        criado_por=autenticado.usuario.id,
        senha_alterada_em=agora_de(requisicao),
    )
    db.add(usuario)
    try:
        db.flush()
    except IntegrityError as erro:
        db.rollback()
        raise ErroApi(409, "usuario_em_uso", "Já existe um usuário com este nome.") from erro
    adicionar_auditoria(
        db,
        requisicao,
        tipo_evento="usuario.criado",
        resultado=ResultadoAuditoria.SUCESSO,
        id_usuario_ator=autenticado.usuario.id,
        tipo_alvo="usuario",
        id_alvo=str(usuario.id),
        detalhes={"perfil": corpo.perfil.value},
    )
    db.commit()
    return usuario, provisoria


def atualizar_usuario(
    requisicao: Request, db: Session, autenticado: ContextoAutenticacao, alvo: Usuario, corpo: UsuarioAlteracao
) -> Usuario:
    eventos: list[tuple[str, dict[str, object]]] = []
    if corpo.perfil is not None and corpo.perfil != alvo.perfil:
        _proibir_a_si_mesmo(autenticado, alvo, "alterar o perfil")
        if alvo.perfil == Perfil.ADMINISTRADOR:
            _garantir_nao_ultimo_administrador(db, alvo)
        eventos.append(
            ("usuario.perfil_alterado", {"perfil_anterior": alvo.perfil.value, "perfil_novo": corpo.perfil.value})
        )
        alvo.perfil = corpo.perfil
        revogadas = revogar_sessoes_usuario(db, alvo.id, motivo="perfil_alterado", agora=agora_de(requisicao))
        eventos[-1][1]["sessoes_revogadas"] = revogadas
    if corpo.nome_exibicao is not None and corpo.nome_exibicao.strip() != alvo.nome_exibicao:
        alvo.nome_exibicao = corpo.nome_exibicao.strip()
        eventos.append(("usuario.atualizado", {}))
    for tipo_evento, detalhes in eventos:
        adicionar_auditoria(
            db,
            requisicao,
            tipo_evento=tipo_evento,
            resultado=ResultadoAuditoria.SUCESSO,
            id_usuario_ator=autenticado.usuario.id,
            tipo_alvo="usuario",
            id_alvo=str(alvo.id),
            detalhes=detalhes,
        )
    db.commit()
    return alvo


def desativar_usuario(requisicao: Request, db: Session, autenticado: ContextoAutenticacao, alvo: Usuario) -> Usuario:
    _proibir_a_si_mesmo(autenticado, alvo, "desativar")
    if not alvo.ativo:
        raise ErroApi(409, "ja_inativo", "O usuário já está desativado.")
    _garantir_nao_ultimo_administrador(db, alvo)
    agora = agora_de(requisicao)
    alvo.ativo = False
    alvo.desativado_em = agora
    alvo.desativado_por = autenticado.usuario.id
    revogadas = revogar_sessoes_usuario(db, alvo.id, motivo="desativado", agora=agora)
    adicionar_auditoria(
        db,
        requisicao,
        tipo_evento="usuario.desativado",
        resultado=ResultadoAuditoria.SUCESSO,
        id_usuario_ator=autenticado.usuario.id,
        tipo_alvo="usuario",
        id_alvo=str(alvo.id),
        detalhes={"sessoes_revogadas": revogadas},
    )
    db.commit()
    return alvo


def reativar_usuario(requisicao: Request, db: Session, autenticado: ContextoAutenticacao, alvo: Usuario) -> Usuario:
    if alvo.ativo:
        raise ErroApi(409, "ja_ativo", "O usuário já está ativo.")
    alvo.ativo = True
    alvo.desativado_em = None
    alvo.desativado_por = None
    adicionar_auditoria(
        db,
        requisicao,
        tipo_evento="usuario.reativado",
        resultado=ResultadoAuditoria.SUCESSO,
        id_usuario_ator=autenticado.usuario.id,
        tipo_alvo="usuario",
        id_alvo=str(alvo.id),
    )
    db.commit()
    return alvo


def redefinir_senha(requisicao: Request, db: Session, autenticado: ContextoAutenticacao, alvo: Usuario) -> str:
    _proibir_a_si_mesmo(autenticado, alvo, "redefinir a senha por aqui; use a troca de senha")
    hasher: HasherSenha = requisicao.app.state.hasher
    agora = agora_de(requisicao)
    provisoria = gerar_senha_provisoria()
    alvo.hash_senha = hasher.hash(provisoria)
    alvo.precisa_trocar_senha = True
    alvo.senha_alterada_em = agora
    revogadas = revogar_sessoes_usuario(db, alvo.id, motivo="senha_redefinida", agora=agora)
    adicionar_auditoria(
        db,
        requisicao,
        tipo_evento="usuario.senha_redefinida",
        resultado=ResultadoAuditoria.SUCESSO,
        id_usuario_ator=autenticado.usuario.id,
        tipo_alvo="usuario",
        id_alvo=str(alvo.id),
        detalhes={"sessoes_revogadas": revogadas},
    )
    db.commit()
    return provisoria


def listar_sessoes(db: Session, id_usuario: uuid.UUID, *, incluir_revogadas: bool) -> list[Sessao]:
    consulta = select(Sessao).where(Sessao.id_usuario == id_usuario).order_by(Sessao.criado_em.desc()).limit(200)
    if not incluir_revogadas:
        consulta = consulta.where(Sessao.revogada_em.is_(None))
    return list(db.scalars(consulta))


def revogar_todas_sessoes(requisicao: Request, db: Session, autenticado: ContextoAutenticacao, alvo: Usuario) -> int:
    revogadas = revogar_sessoes_usuario(db, alvo.id, motivo="revogada_pelo_administrador", agora=agora_de(requisicao))
    adicionar_auditoria(
        db,
        requisicao,
        tipo_evento="usuario.sessoes_revogadas",
        resultado=ResultadoAuditoria.SUCESSO,
        id_usuario_ator=autenticado.usuario.id,
        tipo_alvo="usuario",
        id_alvo=str(alvo.id),
        detalhes={"sessoes_revogadas": revogadas},
    )
    db.commit()
    return revogadas


def revogar_uma_sessao(
    requisicao: Request, db: Session, autenticado: ContextoAutenticacao, id_sessao: uuid.UUID
) -> None:
    sessao = db.get(Sessao, id_sessao)
    if sessao is None:
        raise ErroApi(404, "nao_encontrado", "Sessão não encontrada.")
    revogar_sessao(sessao, motivo="revogada_pelo_administrador", agora=agora_de(requisicao))
    adicionar_auditoria(
        db,
        requisicao,
        tipo_evento="sessao.revogada",
        resultado=ResultadoAuditoria.SUCESSO,
        id_usuario_ator=autenticado.usuario.id,
        tipo_alvo="sessao",
        id_alvo=str(sessao.id),
        detalhes={"id_sessao": str(sessao.id)},
    )
    db.commit()
