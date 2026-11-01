"""Carteiras de operador (somente `carteiras.gerenciar`). A autorização vale no contrato e é assinada pelo owner."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request, status

from tcc_api.dependencias import ContextoAutenticacao, SessaoBanco, exigir_permissao
from tcc_api.esquemas import CarteiraNova, CarteiraSaida
from tcc_api.security.rbac import Permissao
from tcc_api.services import carteiras as servico_carteiras

router = APIRouter(prefix="/api/v1", tags=["carteiras"])
Gerente = Annotated[ContextoAutenticacao, Depends(exigir_permissao(Permissao.CARTEIRAS_GERENCIAR))]


@router.get("/carteiras", response_model=list[CarteiraSaida])
def listar_carteiras(requisicao: Request, db: SessaoBanco, _: Gerente) -> list[CarteiraSaida]:
    """Carteiras cadastradas, com o estado de autorização lido do contrato na hora."""
    return servico_carteiras.listar_carteiras(requisicao, db)


@router.post("/carteiras", response_model=CarteiraSaida, status_code=status.HTTP_201_CREATED)
def registrar_carteira(
    corpo: CarteiraNova, requisicao: Request, db: SessaoBanco, autenticado: Gerente
) -> CarteiraSaida:
    """Só cadastra endereço e rótulo. Autorizar ou revogar acontece on-chain, assinado pela carteira do owner."""
    return servico_carteiras.registrar_carteira(requisicao, db, autenticado, corpo)
