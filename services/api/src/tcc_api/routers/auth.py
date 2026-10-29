"""Autenticação dos funcionários: login, sair, quem sou eu e troca da própria senha."""

from __future__ import annotations

from fastapi import APIRouter, Request, Response, status

from tcc_api.deps import CurrentAuth, DbSession
from tcc_api.schemas import ChangePasswordRequest, LoginRequest, SessionOut
from tcc_api.services import auth as auth_service

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


@router.post("/login", response_model=SessionOut)
def login(body: LoginRequest, request: Request, response: Response, db: DbSession) -> SessionOut:
    """Pública (limitada por tentativas). Cria a sessão e entrega o cookie HttpOnly."""
    return auth_service.login(request, response, db, body.username, body.password)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(request: Request, response: Response, db: DbSession, auth: CurrentAuth) -> None:
    """Qualquer usuário autenticado: revoga a sessão atual."""
    auth_service.logout(request, response, db, auth)


@router.get("/me", response_model=SessionOut)
def me(auth: CurrentAuth) -> SessionOut:
    """Qualquer usuário autenticado: perfil, permissões e token CSRF da sessão."""
    return auth_service.session_out(auth)


@router.post("/change-password", status_code=status.HTTP_204_NO_CONTENT)
def change_password(body: ChangePasswordRequest, request: Request, db: DbSession, auth: CurrentAuth) -> None:
    """Qualquer usuário autenticado (também com senha provisória): troca a própria senha; as outras sessões caem."""
    auth_service.change_password(request, db, auth, body.current_password, body.new_password)
