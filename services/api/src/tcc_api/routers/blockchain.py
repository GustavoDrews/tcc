"""Estado da rede e do contrato, para o painel mostrar se o relayer está pronto para operar."""

from __future__ import annotations

from fastapi import APIRouter, Request

from tcc_api.chain.cliente import ChainIndisponivel, ClienteChain
from tcc_api.chain.relayer import Relayer
from tcc_api.dependencias import AutenticacaoAtual
from tcc_api.erros import ErroApi
from tcc_api.esquemas import EstadoChain, EstadoRelayer

router = APIRouter(prefix="/api/v1", tags=["blockchain"])


@router.get("/blockchain/estado", response_model=EstadoChain)
def estado_chain(requisicao: Request, _: AutenticacaoAtual) -> EstadoChain:
    chain: ClienteChain | None = getattr(requisicao.app.state, "chain", None)
    relayer: Relayer | None = getattr(requisicao.app.state, "relayer", None)
    if chain is None:
        raise ErroApi(503, "chain_indisponivel", "A conexão com a rede não está configurada.")
    try:
        owner = chain.owner()
        estado_relayer = EstadoRelayer(endereco=None, autorizada=False, is_owner=False)
        if relayer is not None:
            estado_relayer = EstadoRelayer(
                endereco=relayer.endereco,
                autorizada=chain.is_operador(relayer.endereco),
                is_owner=chain.is_owner(relayer.endereco),
            )
        return EstadoChain(
            chain_id=requisicao.app.state.configuracao.chain_id,
            endereco_registro=chain.endereco,
            owner=owner,
            pausado=chain.pausado(),
            tarifa_wei_por_wh=str(chain.tarifa()),
            relayer=estado_relayer,
        )
    except ChainIndisponivel as erro:
        raise ErroApi(503, "chain_indisponivel", "O nó da rede não respondeu. Tente novamente.") from erro
