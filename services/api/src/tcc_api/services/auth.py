"""Regras de login, logout e troca de senha. Os endpoints só chamam estas funções."""

from __future__ import annotations

from fastapi import Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from tcc_api.audit import add_audit, record_audit, username_hash
from tcc_api.deps import AuthContext, now_of
from tcc_api.errors import AppError
from tcc_api.models import AuditOutcome, User
from tcc_api.schemas import SessionOut, UserOut
from tcc_api.security.passwords import PasswordHasher, password_policy_problems
from tcc_api.security.rbac import permissions_for
from tcc_api.security.request import client_ip, enforce_origin
from tcc_api.security.sessions import (
    create_session,
    csrf_token_for,
    revoke_session,
    revoke_user_sessions,
)
from tcc_api.security.throttle import LoginThrottle


def session_out(auth: AuthContext) -> SessionOut:
    return SessionOut(
        user=UserOut.model_validate(auth.user),
        permissions=sorted(permission.value for permission in auth.permissions),
        csrf_token=auth.csrf_token,
        idle_expires_at=auth.session.idle_expires_at,
        absolute_expires_at=auth.session.absolute_expires_at,
    )


def normalize_username(raw: str) -> str:
    return raw.strip().lower()


def login(request: Request, response: Response, db: Session, raw_username: str, password: str) -> SessionOut:
    settings = request.app.state.settings
    hasher: PasswordHasher = request.app.state.hasher
    throttle: LoginThrottle = request.app.state.throttle
    enforce_origin(request, settings)

    now = now_of(request)
    ip = client_ip(request, settings.trusted_proxy_hops)
    username = normalize_username(raw_username)

    # O limite vem ANTES do Argon2: quem já estourou as tentativas não gasta CPU do servidor.
    if throttle.is_login_blocked(db, now, username, ip):
        record_audit(
            request,
            event_type="auth.login.blocked",
            outcome=AuditOutcome.DENIED,
            details={"username_hash": username_hash(username)},
        )
        raise AppError(
            429,
            "too_many_attempts",
            "Muitas tentativas. Tente novamente mais tarde.",
            headers={"Retry-After": str(throttle.window_seconds)},
        )

    user = db.scalar(select(User).where(User.username == username))
    if user is None:
        hasher.verify_dummy(password)
        password_ok = False
    else:
        # A senha é conferida mesmo com o usuário desativado: o tempo e a resposta não revelam o estado da conta.
        password_ok = hasher.verify(user.password_hash, password) and user.is_active

    if user is None or not password_ok:
        throttle.record_login_failure(db, now, username, ip)
        db.commit()
        record_audit(
            request,
            event_type="auth.login.failure",
            outcome=AuditOutcome.FAILURE,
            actor_user_id=user.id if user is not None else None,
            details={
                "username_hash": username_hash(username),
                "reason": "inactive" if user and not user.is_active else "invalid",
            },
        )
        raise AppError(401, "invalid_credentials", "Usuário ou senha inválidos.")

    if hasher.needs_rehash(user.password_hash):
        user.password_hash = hasher.hash(password)
    user.last_login_at = now
    session, token = create_session(
        db, user=user, settings=settings, now=now, ip=ip, user_agent=request.headers.get("user-agent")
    )
    add_audit(
        db,
        request,
        event_type="auth.login.success",
        outcome=AuditOutcome.SUCCESS,
        actor_user_id=user.id,
        details={"session_id": str(session.id)},
    )
    db.commit()

    response.set_cookie(
        settings.session_cookie_name,
        token,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="strict",
        path="/",
    )
    return SessionOut(
        user=UserOut.model_validate(user),
        permissions=sorted(permission.value for permission in permissions_for(user.role)),
        csrf_token=csrf_token_for(token),
        idle_expires_at=session.idle_expires_at,
        absolute_expires_at=session.absolute_expires_at,
    )


def logout(request: Request, response: Response, db: Session, auth: AuthContext) -> None:
    settings = request.app.state.settings
    revoke_session(auth.session, reason="logout", now=now_of(request))
    add_audit(
        db,
        request,
        event_type="auth.logout",
        outcome=AuditOutcome.SUCCESS,
        actor_user_id=auth.user.id,
        details={"session_id": str(auth.session.id)},
    )
    db.commit()
    response.delete_cookie(
        settings.session_cookie_name, httponly=True, secure=settings.cookie_secure, samesite="strict", path="/"
    )


def change_password(request: Request, db: Session, auth: AuthContext, current_password: str, new_password: str) -> None:
    hasher: PasswordHasher = request.app.state.hasher
    throttle: LoginThrottle = request.app.state.throttle
    now = now_of(request)
    user = auth.user

    # Sessão roubada não vira ataque de adivinhação da senha atual.
    if throttle.is_password_check_blocked(db, now, user.id):
        raise AppError(
            429,
            "too_many_attempts",
            "Muitas tentativas. Tente novamente mais tarde.",
            headers={"Retry-After": str(throttle.window_seconds)},
        )
    if not hasher.verify(user.password_hash, current_password):
        throttle.record_password_failure(db, now, user.id)
        db.commit()
        record_audit(
            request,
            event_type="auth.password.change_failed",
            outcome=AuditOutcome.FAILURE,
            actor_user_id=user.id,
            details={"reason": "invalid_current_password"},
        )
        raise AppError(403, "invalid_current_password", "Senha atual incorreta.")

    problems = password_policy_problems(new_password, user.username)
    if new_password == current_password:
        problems.append("A nova senha deve ser diferente da atual.")
    if problems:
        raise AppError(422, "weak_password", problems[0], details={"problems": problems})

    user.password_hash = hasher.hash(new_password)
    user.must_change_password = False
    user.password_changed_at = now
    revoked = revoke_user_sessions(db, user.id, reason="password_changed", now=now, except_session_id=auth.session.id)
    add_audit(
        db,
        request,
        event_type="auth.password.changed",
        outcome=AuditOutcome.SUCCESS,
        actor_user_id=user.id,
        details={"sessions_revoked": revoked},
    )
    db.commit()
