"""Carteiras de operador. O cadastro guarda só endereço e rótulo; quem está autorizado vem sempre do contrato."""

from __future__ import annotations

from eth_utils.address import is_same_address
from fastapi import Request
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from tcc_api.audit import add_audit
from tcc_api.chain.client import ChainClient, ChainUnavailable
from tcc_api.chain.relayer import Relayer
from tcc_api.deps import AuthContext, now_of
from tcc_api.errors import AppError
from tcc_api.models import AuditOutcome, Wallet
from tcc_api.schemas import WalletCreate, WalletOut


def _chain(request: Request) -> tuple[ChainClient, Relayer | None]:
    chain: ChainClient | None = getattr(request.app.state, "chain", None)
    if chain is None:
        raise AppError(503, "chain_unavailable", "A conexão com a rede não está configurada.")
    return chain, getattr(request.app.state, "relayer", None)


def _out(wallet: Wallet, *, authorized: bool, relayer: Relayer | None) -> WalletOut:
    return WalletOut(
        id=wallet.id,
        address=wallet.address,
        label=wallet.label,
        created_by=wallet.created_by,
        created_at=wallet.created_at,
        authorized=authorized,
        is_relayer=bool(relayer and is_same_address(relayer.address, wallet.address)),
    )


def list_wallets(request: Request, db: Session) -> list[WalletOut]:
    chain, relayer = _chain(request)
    wallets = db.scalars(select(Wallet).order_by(Wallet.created_at, Wallet.label)).all()
    try:
        return [_out(wallet, authorized=chain.is_operator(wallet.address), relayer=relayer) for wallet in wallets]
    except ChainUnavailable as error:
        raise AppError(503, "chain_unavailable", "O nó da rede não respondeu. Tente novamente.") from error


def register_wallet(request: Request, db: Session, auth: AuthContext, body: WalletCreate) -> WalletOut:
    chain, relayer = _chain(request)
    try:
        if chain.is_owner(body.address):
            raise AppError(422, "owner_is_implicit", "O owner já é operador implícito: não precisa ser cadastrado.")
        authorized = chain.is_operator(body.address)
    except ChainUnavailable as error:
        raise AppError(503, "chain_unavailable", "O nó da rede não respondeu. Tente novamente.") from error

    wallet = Wallet(address=body.address, label=body.label, created_by=auth.user.id, created_at=now_of(request))
    db.add(wallet)
    try:
        db.flush()
    except IntegrityError as error:
        db.rollback()
        raise AppError(409, "wallet_exists", "Esta carteira já está cadastrada.") from error
    add_audit(
        db,
        request,
        event_type="wallet.registered",
        outcome=AuditOutcome.SUCCESS,
        actor_user_id=auth.user.id,
        target_type="wallet",
        target_id=str(wallet.id),
        details={"address": body.address},
    )
    db.commit()
    return _out(wallet, authorized=authorized, relayer=relayer)
