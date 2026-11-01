"""Sessões no servidor: token opaco no cookie, só o SHA-256 no banco, CSRF derivado do token por HMAC.

A sessão vale enquanto não foi revogada, o usuário está ativo e nenhum dos dois prazos (ocioso e absoluto) venceu.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, cast

from sqlalchemy import select, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.orm import Session

from tcc_api.config import Configuracao
from tcc_api.modelos import Sessao, Usuario

# Reescrever `ultimo_acesso_em` a cada requisição geraria uma escrita por leitura; o prazo ocioso desliza a cada minuto.
GRANULARIDADE_DESLIZANTE = timedelta(seconds=60)


def novo_token_sessao() -> str:
    return secrets.token_urlsafe(32)  # 256 bits


def hash_token(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def token_csrf_de(token_sessao: str) -> str:
    """Token CSRF da sessão. Só quem tem o cookie (HttpOnly) consegue calculá-lo; o servidor o recalcula e o
    devolve em `/autenticado/me`, então nada extras é gravado no banco."""
    digest = hmac.new(token_sessao.encode(), b"tcc-api csrf v1", hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def csrf_confere(token_sessao: str, informado: str | None) -> bool:
    return informado is not None and hmac.compare_digest(token_csrf_de(token_sessao), informado)


@dataclass(frozen=True)
class Autenticado:
    sessao: Sessao
    usuario: Usuario


def criar_sessao(
    db: Session,
    *,
    usuario: Usuario,
    configuracao: Configuracao,
    agora: datetime,
    ip: str | None,
    user_agent: str | None,
) -> tuple[Sessao, str]:
    token = novo_token_sessao()
    maximo = agora + timedelta(hours=configuracao.sessao_maxima_horas)
    inatividade = min(agora + timedelta(minutes=configuracao.sessao_inatividade_minutos), maximo)
    sessao = Sessao(
        id=uuid.uuid4(),
        id_usuario=usuario.id,
        hash_token=hash_token(token),
        criado_em=agora,
        ultimo_acesso_em=agora,
        expira_inatividade_em=inatividade,
        expira_em=maximo,
        ip=ip,
        user_agent=(user_agent or "")[:256] or None,
    )
    db.add(sessao)
    db.flush()
    return sessao, token


def autenticar_sessao(db: Session, *, token: str, configuracao: Configuracao, agora: datetime) -> Autenticado | None:
    encontrado = db.execute(
        select(Sessao, Usuario)
        .join(Usuario, Usuario.id == Sessao.id_usuario)
        .where(Sessao.hash_token == hash_token(token))
    ).one_or_none()
    if encontrado is None:
        return None
    sessao, usuario = encontrado
    expirada = agora >= sessao.expira_inatividade_em or agora >= sessao.expira_em
    if sessao.revogada_em is not None or expirada or not usuario.ativo:
        return None
    if agora - sessao.ultimo_acesso_em >= GRANULARIDADE_DESLIZANTE:
        sessao.ultimo_acesso_em = agora
        sessao.expira_inatividade_em = min(
            agora + timedelta(minutes=configuracao.sessao_inatividade_minutos), sessao.expira_em
        )
        db.commit()  # a dependência roda antes do handler: ainda não há outra alteração pendente
    return Autenticado(sessao=sessao, usuario=usuario)


def revogar_sessao(sessao: Sessao, *, motivo: str, agora: datetime) -> None:
    if sessao.revogada_em is None:
        sessao.revogada_em = agora
        sessao.motivo_revogacao = motivo


def revogar_sessoes_usuario(
    db: Session, id_usuario: uuid.UUID, *, motivo: str, agora: datetime, exceto_id_sessao: uuid.UUID | None = None
) -> int:
    consulta = (
        update(Sessao)
        .where(Sessao.id_usuario == id_usuario, Sessao.revogada_em.is_(None))
        .values(revogada_em=agora, motivo_revogacao=motivo)
    )
    if exceto_id_sessao is not None:
        consulta = consulta.where(Sessao.id != exceto_id_sessao)
    return cast(CursorResult[Any], db.execute(consulta)).rowcount
