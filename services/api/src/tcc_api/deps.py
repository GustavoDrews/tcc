"""Dependências do FastAPI: sessão atual, CSRF/Origin e permissão exigida.

Toda rota privada declara `Depends(require_permission(...))` (ou `CurrentAuth` quando só exige estar autenticado).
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

from tcc_api.audit import record_audit
from tcc_api.db import get_db
from tcc_api.errors import AppError
from tcc_api.models import AuditOutcome, User, UserSession
from tcc_api.security.rbac import Permission, permissions_for
from tcc_api.security.request import UNSAFE_METHODS, enforce_origin
from tcc_api.security.sessions import authenticate_session, csrf_matches, csrf_token_for

DbSession = Annotated[Session, Depends(get_db)]


def now_of(request: Request) -> datetime:
    """Hora atual da API (relógio injetável nos testes)."""
    now: datetime = request.app.state.clock()
    return now


@dataclass(frozen=True)
class AuthContext:
    user: User
    session: UserSession
    token: str
    permissions: frozenset[Permission]
    csrf_token: str


def current_auth(request: Request, db: DbSession) -> AuthContext:
    settings = request.app.state.settings
    token = request.cookies.get(settings.session_cookie_name)
    if not token:
        raise AppError(401, "unauthenticated", "Sessão ausente ou expirada.")
    found = authenticate_session(db, token=token, settings=settings, now=now_of(request))
    if found is None:
        raise AppError(401, "unauthenticated", "Sessão ausente ou expirada.")
    if request.method in UNSAFE_METHODS:
        enforce_origin(request, settings)
        if not csrf_matches(token, request.headers.get("x-csrf-token")):
            raise AppError(403, "csrf_invalid", "Token CSRF ausente ou inválido.")
    return AuthContext(
        user=found.user,
        session=found.session,
        token=token,
        permissions=permissions_for(found.user.role),
        csrf_token=csrf_token_for(token),
    )


CurrentAuth = Annotated[AuthContext, Depends(current_auth)]


def require_permission(permission: Permission) -> Callable[..., AuthContext]:
    """Exige sessão válida e a permissão. Quem ainda precisa trocar a senha só usa as rotas de `/auth`."""

    def dependency(request: Request, auth: CurrentAuth) -> AuthContext:
        if auth.user.must_change_password:
            raise AppError(403, "password_change_required", "Troque a senha provisória para continuar.")
        if permission not in auth.permissions:
            record_audit(
                request,
                event_type="authz.denied",
                outcome=AuditOutcome.DENIED,
                actor_user_id=auth.user.id,
                details={"permission": permission.value, "method": request.method, "path": request.url.path},
            )
            raise AppError(403, "forbidden", "Sem permissão para esta operação.")
        return auth

    dependency.permission = permission  # type: ignore[attr-defined]  # marcador lido pelo teste de cobertura das rotas
    return dependency


def require_any_permission(*permissions: Permission) -> Callable[..., AuthContext]:
    """Como `require_permission`, mas basta ter UMA das permissões (ver todas as operações ou só as próprias)."""

    def dependency(request: Request, auth: CurrentAuth) -> AuthContext:
        if auth.user.must_change_password:
            raise AppError(403, "password_change_required", "Troque a senha provisória para continuar.")
        if not any(permission in auth.permissions for permission in permissions):
            record_audit(
                request,
                event_type="authz.denied",
                outcome=AuditOutcome.DENIED,
                actor_user_id=auth.user.id,
                details={"permission": permissions[0].value, "method": request.method, "path": request.url.path},
            )
            raise AppError(403, "forbidden", "Sem permissão para esta operação.")
        return auth

    dependency.permission = permissions[0]  # type: ignore[attr-defined]
    dependency.permissions = permissions  # type: ignore[attr-defined]
    return dependency


_IDEMPOTENCY_KEY = re.compile(r"^[A-Za-z0-9_-]{8,80}$")


def idempotency_key(key: Annotated[str | None, Header(alias="Idempotency-Key")] = None) -> str:
    """Toda escrita que vira transação exige a chave: repetir o pedido com a mesma chave não envia outra transação."""
    if key is None or not _IDEMPOTENCY_KEY.match(key):
        raise AppError(
            422,
            "idempotency_key_required",
            "Informe o cabeçalho Idempotency-Key (8 a 80 caracteres: letras, dígitos, '-' ou '_').",
        )
    return key


IdempotencyKey = Annotated[str, Depends(idempotency_key)]
