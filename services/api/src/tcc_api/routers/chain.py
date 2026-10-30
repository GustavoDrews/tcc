"""Estado da rede e do contrato, para o painel mostrar se o relayer está pronto para operar."""

from __future__ import annotations

from fastapi import APIRouter, Request

from tcc_api.chain.client import ChainClient, ChainUnavailable
from tcc_api.chain.relayer import Relayer
from tcc_api.deps import CurrentAuth
from tcc_api.errors import AppError
from tcc_api.schemas import ChainStatus, RelayerStatus

router = APIRouter(prefix="/api/v1", tags=["chain"])


@router.get("/chain/status", response_model=ChainStatus)
def chain_status(request: Request, _: CurrentAuth) -> ChainStatus:
    chain: ChainClient | None = getattr(request.app.state, "chain", None)
    relayer: Relayer | None = getattr(request.app.state, "relayer", None)
    if chain is None:
        raise AppError(503, "chain_unavailable", "A conexão com a rede não está configurada.")
    try:
        owner = chain.owner()
        relayer_status = RelayerStatus(address=None, authorized=False, is_owner=False)
        if relayer is not None:
            relayer_status = RelayerStatus(
                address=relayer.address,
                authorized=chain.is_operator(relayer.address),
                is_owner=chain.is_owner(relayer.address),
            )
        return ChainStatus(
            chain_id=request.app.state.settings.chain_id,
            registry_address=chain.address,
            owner=owner,
            paused=chain.paused(),
            tariff_wei_per_wh=str(chain.tariff()),
            relayer=relayer_status,
        )
    except ChainUnavailable as error:
        raise AppError(503, "chain_unavailable", "O nó da rede não respondeu. Tente novamente.") from error
