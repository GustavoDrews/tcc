"""Dependências do FastAPI: sessão atual, CSRF/Origin e permissão exigida.

Toda rota privada declara `Depends(exigir_permissao(...))` (ou `AutenticacaoAtual` quando só exige estar autenticado).
Um teste percorre as rotas e reprova qualquer uma sem uma das duas.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated

from fastapi import Depends, Header, Request
from sqlalchemy.orm import Session

from tcc_api.auditoria import registrar_auditoria
from tcc_api.banco import get_banco
from tcc_api.erros import ErroApi
from tcc_api.modelos import ResultadoAuditoria, Sessao, Usuario
from tcc_api.security.rbac import Permissao, permissoes_de
from tcc_api.security.requisicao import METODOS_INSEGUROS, exigir_origem
from tcc_api.security.sessoes import autenticar_sessao, csrf_confere, token_csrf_de

SessaoBanco = Annotated[Session, Depends(get_banco)]


def agora_de(requisicao: Request) -> datetime:
    """Hora atual da API (relógio injetável nos testes)."""
    agora: datetime = requisicao.app.state.relogio()
    return agora


@dataclass(frozen=True)
class ContextoAutenticacao:
    usuario: Usuario
    sessao: Sessao
    token: str
    permissoes: frozenset[Permissao]
    token_csrf: str


def autenticacao_atual(requisicao: Request, db: SessaoBanco) -> ContextoAutenticacao:
    configuracao = requisicao.app.state.configuracao
    token = requisicao.cookies.get(configuracao.nome_cookie_sessao)
    if not token:
        raise ErroApi(401, "nao_autenticado", "Sessão ausente ou expirada.")
    encontrado = autenticar_sessao(db, token=token, configuracao=configuracao, agora=agora_de(requisicao))
    if encontrado is None:
        raise ErroApi(401, "nao_autenticado", "Sessão ausente ou expirada.")
    if requisicao.method in METODOS_INSEGUROS:
        exigir_origem(requisicao, configuracao)
        if not csrf_confere(token, requisicao.headers.get("x-csrf-token")):
            raise ErroApi(403, "csrf_invalido", "Token CSRF ausente ou inválido.")
    return ContextoAutenticacao(
        usuario=encontrado.usuario,
        sessao=encontrado.sessao,
        token=token,
        permissoes=permissoes_de(encontrado.usuario.perfil),
        token_csrf=token_csrf_de(token),
    )


AutenticacaoAtual = Annotated[ContextoAutenticacao, Depends(autenticacao_atual)]


def exigir_permissao(permissao: Permissao) -> Callable[..., ContextoAutenticacao]:
    """Exige sessão válida e a permissão. Quem ainda precisa trocar a senha só usa as rotas de `/autenticacao`."""

    def dependencia(requisicao: Request, autenticado: AutenticacaoAtual) -> ContextoAutenticacao:
        if autenticado.usuario.precisa_trocar_senha:
            raise ErroApi(403, "troca_senha_obrigatoria", "Troque a senha provisória para continuar.")
        if permissao not in autenticado.permissoes:
            registrar_auditoria(
                requisicao,
                tipo_evento="autorizacao.negada",
                resultado=ResultadoAuditoria.NEGADO,
                id_usuario_ator=autenticado.usuario.id,
                detalhes={"permissao": permissao.value, "metodo": requisicao.method, "caminho": requisicao.url.path},
            )
            raise ErroApi(403, "proibido", "Sem permissão para esta operação.")
        return autenticado

    dependencia.permissao = permissao  # type: ignore[attr-defined]  # marcador lido pelo teste de cobertura das rotas
    return dependencia


def exigir_alguma_permissao(*permissoes: Permissao) -> Callable[..., ContextoAutenticacao]:
    """Como `exigir_permissao`, mas basta uma das permissões (ver todas as operações ou só as próprias)."""

    def dependencia(requisicao: Request, autenticado: AutenticacaoAtual) -> ContextoAutenticacao:
        if autenticado.usuario.precisa_trocar_senha:
            raise ErroApi(403, "troca_senha_obrigatoria", "Troque a senha provisória para continuar.")
        if not any(permissao in autenticado.permissoes for permissao in permissoes):
            registrar_auditoria(
                requisicao,
                tipo_evento="autorizacao.negada",
                resultado=ResultadoAuditoria.NEGADO,
                id_usuario_ator=autenticado.usuario.id,
                detalhes={
                    "permissao": permissoes[0].value,
                    "metodo": requisicao.method,
                    "caminho": requisicao.url.path,
                },
            )
            raise ErroApi(403, "proibido", "Sem permissão para esta operação.")
        return autenticado

    dependencia.permissao = permissoes[0]  # type: ignore[attr-defined]
    dependencia.permissoes = permissoes  # type: ignore[attr-defined]
    return dependencia


_CHAVE_IDEMPOTENCIA = re.compile(r"^[A-Za-z0-9_-]{8,80}$")


def chave_idempotencia(chave: Annotated[str | None, Header(alias="Idempotency-Key")] = None) -> str:
    """Toda escrita que vira transação exige a chave: repetir o pedido com a mesma chave não envia outra transação."""
    if chave is None or not _CHAVE_IDEMPOTENCIA.match(chave):
        raise ErroApi(
            422,
            "chave_idempotencia_obrigatoria",
            "Informe o cabeçalho Idempotency-Key (8 a 80 caracteres: letras, dígitos, '-' ou '_').",
        )
    return chave


ChaveIdempotencia = Annotated[str, Depends(chave_idempotencia)]
