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

from tcc_api.config import Settings
from tcc_api.models import User, UserSession

# Reescrever `last_seen_at` a cada requisição geraria uma escrita por leitura; o prazo ocioso desliza a cada minuto.
SLIDING_GRANULARITY = timedelta(seconds=60)


def new_session_token() -> str:
    return secrets.token_urlsafe(32)  # 256 bits


def hash_token(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def csrf_token_for(session_token: str) -> str:
    """Token CSRF da sessão. Só quem tem o cookie (HttpOnly) consegue calculá-lo; o servidor o recalcula e o
    devolve em `/auth/me`, então nada extra é gravado no banco."""
    digest = hmac.new(session_token.encode(), b"tcc-api csrf v1", hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def csrf_matches(session_token: str, supplied: str | None) -> bool:
    return supplied is not None and hmac.compare_digest(csrf_token_for(session_token), supplied)


@dataclass(frozen=True)
class Authenticated:
    session: UserSession
    user: User


def create_session(
    db: Session, *, user: User, settings: Settings, now: datetime, ip: str | None, user_agent: str | None
) -> tuple[UserSession, str]:
    token = new_session_token()
    absolute = now + timedelta(hours=settings.session_absolute_hours)
    idle = min(now + timedelta(minutes=settings.session_idle_minutes), absolute)
    session = UserSession(
        id=uuid.uuid4(),
        user_id=user.id,
        token_hash=hash_token(token),
        created_at=now,
        last_seen_at=now,
        idle_expires_at=idle,
        absolute_expires_at=absolute,
        ip=ip,
        user_agent=(user_agent or "")[:256] or None,
    )
    db.add(session)
    db.flush()
    return session, token


def authenticate_session(db: Session, *, token: str, settings: Settings, now: datetime) -> Authenticated | None:
    found = db.execute(
        select(UserSession, User)
        .join(User, User.id == UserSession.user_id)
        .where(UserSession.token_hash == hash_token(token))
    ).one_or_none()
    if found is None:
        return None
    session, user = found
    expired = now >= session.idle_expires_at or now >= session.absolute_expires_at
    if session.revoked_at is not None or expired or not user.is_active:
        return None
    if now - session.last_seen_at >= SLIDING_GRANULARITY:
        session.last_seen_at = now
        session.idle_expires_at = min(
            now + timedelta(minutes=settings.session_idle_minutes), session.absolute_expires_at
        )
        db.commit()  # a dependência roda antes do handler: ainda não há outra alteração pendente
    return Authenticated(session=session, user=user)


def revoke_session(session: UserSession, *, reason: str, now: datetime) -> None:
    if session.revoked_at is None:
        session.revoked_at = now
        session.revoked_reason = reason


def revoke_user_sessions(
    db: Session, user_id: uuid.UUID, *, reason: str, now: datetime, except_session_id: uuid.UUID | None = None
) -> int:
    statement = (
        update(UserSession)
        .where(UserSession.user_id == user_id, UserSession.revoked_at.is_(None))
        .values(revoked_at=now, revoked_reason=reason)
    )
    if except_session_id is not None:
        statement = statement.where(UserSession.id != except_session_id)
    return cast(CursorResult[Any], db.execute(statement)).rowcount
