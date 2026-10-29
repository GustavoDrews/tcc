"""Carteiras de operador (somente `wallets.manage`). A autorização vale no contrato e é assinada pelo owner."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request, status

from tcc_api.deps import AuthContext, DbSession, require_permission
from tcc_api.schemas import WalletCreate, WalletOut
from tcc_api.security.rbac import Permission
from tcc_api.services import wallets as wallets_service

router = APIRouter(prefix="/api/v1", tags=["wallets"])
Manager = Annotated[AuthContext, Depends(require_permission(Permission.WALLETS_MANAGE))]


@router.get("/wallets", response_model=list[WalletOut])
def list_wallets(request: Request, db: DbSession, _: Manager) -> list[WalletOut]:
    """Carteiras cadastradas, com o estado de autorização lido do contrato na hora."""
    return wallets_service.list_wallets(request, db)


@router.post("/wallets", response_model=WalletOut, status_code=status.HTTP_201_CREATED)
def register_wallet(body: WalletCreate, request: Request, db: DbSession, auth: Manager) -> WalletOut:
    """Só cadastra endereço e rótulo. Autorizar ou revogar acontece on-chain, assinado pela carteira do owner."""
    return wallets_service.register_wallet(request, db, auth, body)
