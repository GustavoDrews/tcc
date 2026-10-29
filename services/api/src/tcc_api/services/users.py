"""Administração de usuários e sessões. Só o administrador chega aqui (`users.manage`).

Regras que valem sempre, mesmo para um administrador:
- ninguém altera o próprio perfil nem se desativa (evita promoção própria e trancar a si mesmo para fora);
- o último administrador ativo não pode ser desativado nem rebaixado (travado por linha, sem corrida);
- mudar o perfil, desativar ou redefinir a senha derruba as sessões do usuário.
"""

from __future__ import annotations

import secrets
import uuid

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from tcc_api.audit import add_audit
from tcc_api.deps import AuthContext, now_of
from tcc_api.errors import AppError
from tcc_api.models import AuditOutcome, Role, User, UserSession
from tcc_api.schemas import UserCreate, UserUpdate
from tcc_api.security.passwords import PasswordHasher
from tcc_api.security.sessions import revoke_session, revoke_user_sessions


def generate_temporary_password() -> str:
    return secrets.token_urlsafe(12)  # 16 caracteres; atende à política e só aparece uma vez na resposta


def get_user_or_404(db: Session, user_id: uuid.UUID) -> User:
    user = db.get(User, user_id)
    if user is None:
        raise AppError(404, "not_found", "Usuário não encontrado.")
    return user


def _forbid_self(auth: AuthContext, target: User, what: str) -> None:
    if target.id == auth.user.id:
        raise AppError(403, "cannot_modify_self", f"Você não pode {what} da sua própria conta.")


def _ensure_not_last_admin(db: Session, target: User) -> None:
    """Trava as linhas dos administradores ativos e recusa se `target` for o único."""
    if target.role != Role.ADMIN or not target.is_active:
        return
    admin_ids = db.scalars(select(User.id).where(User.role == Role.ADMIN, User.is_active).with_for_update()).all()
    if target.id in admin_ids and len(admin_ids) <= 1:
        raise AppError(
            409, "last_admin", "Este é o último administrador ativo: a conta precisa continuar ativa e administradora."
        )


def list_users(db: Session, *, is_active: bool | None, role: Role | None, limit: int, offset: int) -> list[User]:
    statement = select(User).order_by(User.created_at, User.username).limit(limit).offset(offset)
    if is_active is not None:
        statement = statement.where(User.is_active == is_active)
    if role is not None:
        statement = statement.where(User.role == role)
    return list(db.scalars(statement))


def create_user(request: Request, db: Session, auth: AuthContext, body: UserCreate) -> tuple[User, str]:
    hasher: PasswordHasher = request.app.state.hasher
    temporary = generate_temporary_password()
    user = User(
        username=body.username,
        display_name=body.display_name.strip(),
        role=body.role,
        password_hash=hasher.hash(temporary),
        must_change_password=True,
        is_active=True,
        created_by=auth.user.id,
        password_changed_at=now_of(request),
    )
    db.add(user)
    try:
        db.flush()
    except IntegrityError as error:
        db.rollback()
        raise AppError(409, "username_taken", "Já existe um usuário com este nome.") from error
    add_audit(
        db,
        request,
        event_type="user.created",
        outcome=AuditOutcome.SUCCESS,
        actor_user_id=auth.user.id,
        target_type="user",
        target_id=str(user.id),
        details={"role": body.role.value},
    )
    db.commit()
    return user, temporary


def update_user(request: Request, db: Session, auth: AuthContext, target: User, body: UserUpdate) -> User:
    events: list[tuple[str, dict[str, object]]] = []
    if body.role is not None and body.role != target.role:
        _forbid_self(auth, target, "alterar o perfil")
        if target.role == Role.ADMIN:
            _ensure_not_last_admin(db, target)
        events.append(("user.role_changed", {"previous_role": target.role.value, "new_role": body.role.value}))
        target.role = body.role
        revoked = revoke_user_sessions(db, target.id, reason="role_changed", now=now_of(request))
        events[-1][1]["sessions_revoked"] = revoked
    if body.display_name is not None and body.display_name.strip() != target.display_name:
        target.display_name = body.display_name.strip()
        events.append(("user.updated", {}))
    for event_type, details in events:
        add_audit(
            db,
            request,
            event_type=event_type,
            outcome=AuditOutcome.SUCCESS,
            actor_user_id=auth.user.id,
            target_type="user",
            target_id=str(target.id),
            details=details,
        )
    db.commit()
    return target


def deactivate_user(request: Request, db: Session, auth: AuthContext, target: User) -> User:
    _forbid_self(auth, target, "desativar")
    if not target.is_active:
        raise AppError(409, "already_inactive", "O usuário já está desativado.")
    _ensure_not_last_admin(db, target)
    now = now_of(request)
    target.is_active = False
    target.deactivated_at = now
    target.deactivated_by = auth.user.id
    revoked = revoke_user_sessions(db, target.id, reason="deactivated", now=now)
    add_audit(
        db,
        request,
        event_type="user.deactivated",
        outcome=AuditOutcome.SUCCESS,
        actor_user_id=auth.user.id,
        target_type="user",
        target_id=str(target.id),
        details={"sessions_revoked": revoked},
    )
    db.commit()
    return target


def reactivate_user(request: Request, db: Session, auth: AuthContext, target: User) -> User:
    if target.is_active:
        raise AppError(409, "already_active", "O usuário já está ativo.")
    target.is_active = True
    target.deactivated_at = None
    target.deactivated_by = None
    add_audit(
        db,
        request,
        event_type="user.reactivated",
        outcome=AuditOutcome.SUCCESS,
        actor_user_id=auth.user.id,
        target_type="user",
        target_id=str(target.id),
    )
    db.commit()
    return target


def reset_password(request: Request, db: Session, auth: AuthContext, target: User) -> str:
    _forbid_self(auth, target, "redefinir a senha por aqui; use a troca de senha")
    hasher: PasswordHasher = request.app.state.hasher
    now = now_of(request)
    temporary = generate_temporary_password()
    target.password_hash = hasher.hash(temporary)
    target.must_change_password = True
    target.password_changed_at = now
    revoked = revoke_user_sessions(db, target.id, reason="password_reset", now=now)
    add_audit(
        db,
        request,
        event_type="user.password_reset",
        outcome=AuditOutcome.SUCCESS,
        actor_user_id=auth.user.id,
        target_type="user",
        target_id=str(target.id),
        details={"sessions_revoked": revoked},
    )
    db.commit()
    return temporary


def list_sessions(db: Session, user_id: uuid.UUID, *, include_revoked: bool) -> list[UserSession]:
    statement = (
        select(UserSession).where(UserSession.user_id == user_id).order_by(UserSession.created_at.desc()).limit(200)
    )
    if not include_revoked:
        statement = statement.where(UserSession.revoked_at.is_(None))
    return list(db.scalars(statement))


def revoke_all_sessions(request: Request, db: Session, auth: AuthContext, target: User) -> int:
    revoked = revoke_user_sessions(db, target.id, reason="revoked_by_admin", now=now_of(request))
    add_audit(
        db,
        request,
        event_type="user.sessions_revoked",
        outcome=AuditOutcome.SUCCESS,
        actor_user_id=auth.user.id,
        target_type="user",
        target_id=str(target.id),
        details={"sessions_revoked": revoked},
    )
    db.commit()
    return revoked


def revoke_one_session(request: Request, db: Session, auth: AuthContext, session_id: uuid.UUID) -> None:
    session = db.get(UserSession, session_id)
    if session is None:
        raise AppError(404, "not_found", "Sessão não encontrada.")
    revoke_session(session, reason="revoked_by_admin", now=now_of(request))
    add_audit(
        db,
        request,
        event_type="session.revoked",
        outcome=AuditOutcome.SUCCESS,
        actor_user_id=auth.user.id,
        target_type="session",
        target_id=str(session.id),
        details={"session_id": str(session.id)},
    )
    db.commit()
