"""Administração de usuários e sessões (somente `users.manage`, isto é, o administrador)."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response, status

from tcc_api.deps import AuthContext, DbSession, require_permission
from tcc_api.models import Role
from tcc_api.schemas import (
    SessionAdminOut,
    SessionsRevoked,
    TemporaryPassword,
    UserAdminOut,
    UserCreate,
    UserCreated,
    UserUpdate,
)
from tcc_api.security.rbac import Permission
from tcc_api.services import users as users_service

router = APIRouter(prefix="/api/v1", tags=["users"])
Admin = Annotated[AuthContext, Depends(require_permission(Permission.USERS_MANAGE))]


@router.get("/users", response_model=list[UserAdminOut])
def list_users(
    db: DbSession,
    _: Admin,
    is_active: Annotated[bool | None, Query(alias="isActive")] = None,
    role: Role | None = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[UserAdminOut]:
    users = users_service.list_users(db, is_active=is_active, role=role, limit=limit, offset=offset)
    return [UserAdminOut.model_validate(user) for user in users]


@router.post("/users", response_model=UserCreated, status_code=status.HTTP_201_CREATED)
def create_user(body: UserCreate, request: Request, db: DbSession, auth: Admin) -> UserCreated:
    """Cria o usuário com uma senha provisória gerada pelo servidor, mostrada uma única vez."""
    user, temporary = users_service.create_user(request, db, auth, body)
    return UserCreated(user=UserAdminOut.model_validate(user), temporary_password=temporary)


@router.get("/users/{user_id}", response_model=UserAdminOut)
def get_user(user_id: uuid.UUID, db: DbSession, _: Admin) -> UserAdminOut:
    return UserAdminOut.model_validate(users_service.get_user_or_404(db, user_id))


@router.patch("/users/{user_id}", response_model=UserAdminOut)
def update_user(user_id: uuid.UUID, body: UserUpdate, request: Request, db: DbSession, auth: Admin) -> UserAdminOut:
    target = users_service.get_user_or_404(db, user_id)
    return UserAdminOut.model_validate(users_service.update_user(request, db, auth, target, body))


@router.post("/users/{user_id}/deactivate", response_model=UserAdminOut)
def deactivate_user(user_id: uuid.UUID, request: Request, db: DbSession, auth: Admin) -> UserAdminOut:
    target = users_service.get_user_or_404(db, user_id)
    return UserAdminOut.model_validate(users_service.deactivate_user(request, db, auth, target))


@router.post("/users/{user_id}/reactivate", response_model=UserAdminOut)
def reactivate_user(user_id: uuid.UUID, request: Request, db: DbSession, auth: Admin) -> UserAdminOut:
    target = users_service.get_user_or_404(db, user_id)
    return UserAdminOut.model_validate(users_service.reactivate_user(request, db, auth, target))


@router.post("/users/{user_id}/reset-password", response_model=TemporaryPassword)
def reset_password(user_id: uuid.UUID, request: Request, db: DbSession, auth: Admin) -> TemporaryPassword:
    target = users_service.get_user_or_404(db, user_id)
    return TemporaryPassword(temporary_password=users_service.reset_password(request, db, auth, target))


@router.get("/users/{user_id}/sessions", response_model=list[SessionAdminOut])
def list_sessions(
    user_id: uuid.UUID,
    db: DbSession,
    _: Admin,
    include_revoked: Annotated[bool, Query(alias="includeRevoked")] = False,
) -> list[SessionAdminOut]:
    users_service.get_user_or_404(db, user_id)
    sessions = users_service.list_sessions(db, user_id, include_revoked=include_revoked)
    return [SessionAdminOut.model_validate(session) for session in sessions]


@router.delete("/users/{user_id}/sessions", response_model=SessionsRevoked)
def revoke_all_sessions(user_id: uuid.UUID, request: Request, db: DbSession, auth: Admin) -> SessionsRevoked:
    target = users_service.get_user_or_404(db, user_id)
    return SessionsRevoked(revoked=users_service.revoke_all_sessions(request, db, auth, target))


@router.delete("/sessions/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
def revoke_session(session_id: uuid.UUID, request: Request, db: DbSession, auth: Admin) -> Response:
    users_service.revoke_one_session(request, db, auth, session_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
