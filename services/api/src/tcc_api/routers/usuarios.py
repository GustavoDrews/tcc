"""Administração de usuários e sessões (somente `usuarios.gerenciar`, isto é, o administrador)."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response, status

from tcc_api.dependencias import ContextoAutenticacao, SessaoBanco, exigir_permissao
from tcc_api.esquemas import (
    SenhaProvisoria,
    SessaoAdminSaida,
    SessoesRevogadas,
    UsuarioAdminSaida,
    UsuarioAlteracao,
    UsuarioCriado,
    UsuarioNovo,
)
from tcc_api.modelos import Perfil
from tcc_api.security.rbac import Permissao
from tcc_api.services import usuarios as servico_usuarios

router = APIRouter(prefix="/api/v1", tags=["usuarios"])
Administrador = Annotated[ContextoAutenticacao, Depends(exigir_permissao(Permissao.USUARIOS_GERENCIAR))]


@router.get("/usuarios", response_model=list[UsuarioAdminSaida])
def listar_usuarios(
    db: SessaoBanco,
    _: Administrador,
    ativo: Annotated[bool | None, Query(alias="ativo")] = None,
    perfil: Perfil | None = None,
    limite: Annotated[int, Query(ge=1, le=500)] = 100,
    deslocamento: Annotated[int, Query(ge=0)] = 0,
) -> list[UsuarioAdminSaida]:
    usuarios = servico_usuarios.listar_usuarios(
        db, ativo=ativo, perfil=perfil, limite=limite, deslocamento=deslocamento
    )
    return [UsuarioAdminSaida.model_validate(usuario) for usuario in usuarios]


@router.post("/usuarios", response_model=UsuarioCriado, status_code=status.HTTP_201_CREATED)
def criar_usuario(
    corpo: UsuarioNovo, requisicao: Request, db: SessaoBanco, autenticado: Administrador
) -> UsuarioCriado:
    """Cria o usuário com uma senha provisória gerada pelo servidor, mostrada uma única vez."""
    usuario, provisoria = servico_usuarios.criar_usuario(requisicao, db, autenticado, corpo)
    return UsuarioCriado(usuario=UsuarioAdminSaida.model_validate(usuario), senha_provisoria=provisoria)


@router.get("/usuarios/{id_usuario}", response_model=UsuarioAdminSaida)
def get_user(id_usuario: uuid.UUID, db: SessaoBanco, _: Administrador) -> UsuarioAdminSaida:
    return UsuarioAdminSaida.model_validate(servico_usuarios.get_usuario_ou_404(db, id_usuario))


@router.patch("/usuarios/{id_usuario}", response_model=UsuarioAdminSaida)
def atualizar_usuario(
    id_usuario: uuid.UUID, corpo: UsuarioAlteracao, requisicao: Request, db: SessaoBanco, autenticado: Administrador
) -> UsuarioAdminSaida:
    alvo = servico_usuarios.get_usuario_ou_404(db, id_usuario)
    return UsuarioAdminSaida.model_validate(
        servico_usuarios.atualizar_usuario(requisicao, db, autenticado, alvo, corpo)
    )


@router.post("/usuarios/{id_usuario}/desativar", response_model=UsuarioAdminSaida)
def desativar_usuario(
    id_usuario: uuid.UUID, requisicao: Request, db: SessaoBanco, autenticado: Administrador
) -> UsuarioAdminSaida:
    alvo = servico_usuarios.get_usuario_ou_404(db, id_usuario)
    return UsuarioAdminSaida.model_validate(servico_usuarios.desativar_usuario(requisicao, db, autenticado, alvo))


@router.post("/usuarios/{id_usuario}/reativar", response_model=UsuarioAdminSaida)
def reativar_usuario(
    id_usuario: uuid.UUID, requisicao: Request, db: SessaoBanco, autenticado: Administrador
) -> UsuarioAdminSaida:
    alvo = servico_usuarios.get_usuario_ou_404(db, id_usuario)
    return UsuarioAdminSaida.model_validate(servico_usuarios.reativar_usuario(requisicao, db, autenticado, alvo))


@router.post("/usuarios/{id_usuario}/redefinir-senha", response_model=SenhaProvisoria)
def redefinir_senha(
    id_usuario: uuid.UUID, requisicao: Request, db: SessaoBanco, autenticado: Administrador
) -> SenhaProvisoria:
    alvo = servico_usuarios.get_usuario_ou_404(db, id_usuario)
    return SenhaProvisoria(senha_provisoria=servico_usuarios.redefinir_senha(requisicao, db, autenticado, alvo))


@router.get("/usuarios/{id_usuario}/sessoes", response_model=list[SessaoAdminSaida])
def listar_sessoes(
    id_usuario: uuid.UUID,
    db: SessaoBanco,
    _: Administrador,
    incluir_revogadas: Annotated[bool, Query(alias="incluirRevogadas")] = False,
) -> list[SessaoAdminSaida]:
    servico_usuarios.get_usuario_ou_404(db, id_usuario)
    sessoes = servico_usuarios.listar_sessoes(db, id_usuario, incluir_revogadas=incluir_revogadas)
    return [SessaoAdminSaida.model_validate(sessao) for sessao in sessoes]


@router.delete("/usuarios/{id_usuario}/sessoes", response_model=SessoesRevogadas)
def revogar_todas_sessoes(
    id_usuario: uuid.UUID, requisicao: Request, db: SessaoBanco, autenticado: Administrador
) -> SessoesRevogadas:
    alvo = servico_usuarios.get_usuario_ou_404(db, id_usuario)
    return SessoesRevogadas(revogadas=servico_usuarios.revogar_todas_sessoes(requisicao, db, autenticado, alvo))


@router.delete("/sessoes/{id_sessao}", status_code=status.HTTP_204_NO_CONTENT)
def revogar_sessao(id_sessao: uuid.UUID, requisicao: Request, db: SessaoBanco, autenticado: Administrador) -> Response:
    servico_usuarios.revogar_uma_sessao(requisicao, db, autenticado, id_sessao)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
