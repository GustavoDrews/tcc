"""Transações de governança assinadas pelo owner (tarifa, autorizar/revogar operador): a API só confere e registra."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from tcc_api.dependencias import ContextoAutenticacao, SessaoBanco, exigir_permissao
from tcc_api.esquemas import ConfirmacaoGovernanca, OperacaoSaida
from tcc_api.security.rbac import Permissao
from tcc_api.services import governanca as servico_governanca

router = APIRouter(prefix="/api/v1", tags=["governanca"])


@router.post("/governanca/transacoes", response_model=OperacaoSaida, status_code=201)
def confirmar_transacao(
    corpo: ConfirmacaoGovernanca,
    requisicao: Request,
    resposta: Response,
    db: SessaoBanco,
    autenticado: Annotated[ContextoAutenticacao, Depends(exigir_permissao(Permissao.GOVERNANCA_CONFIRMAR))],
) -> OperacaoSaida:
    """Registra por evidência uma transação do owner já minerada. Repetir o mesmo hash devolve o registro (200)."""
    return servico_governanca.confirmar_transacao(requisicao, resposta, db, autenticado, corpo.hash_transacao)
