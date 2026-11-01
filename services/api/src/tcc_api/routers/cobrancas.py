"""Cobranças pelo relayer: criação (individual ou em lote, uma chamada por medidor) e cancelamento."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Request, Response

from tcc_api.dependencias import ChaveIdempotencia, ContextoAutenticacao, SessaoBanco, exigir_permissao
from tcc_api.esquemas import LIMITE_UINT, OperacaoSaida, PedidoCriarCobranca, PedidoMotivo
from tcc_api.modelos import TipoOperacao
from tcc_api.security.rbac import Permissao
from tcc_api.services.operacoes import ESPECIFICACOES, executar

router = APIRouter(prefix="/api/v1", tags=["cobrancas"])
IdCobranca = Annotated[int, Path(ge=1, lt=LIMITE_UINT)]


@router.post("/cobrancas", response_model=OperacaoSaida, status_code=201)
def criar_cobranca(
    corpo: PedidoCriarCobranca,
    requisicao: Request,
    resposta: Response,
    db: SessaoBanco,
    autenticado: Annotated[ContextoAutenticacao, Depends(exigir_permissao(Permissao.COBRANCAS_CRIAR))],
    chave: ChaveIdempotencia,
) -> OperacaoSaida:
    """`criarCobranca`. Período, tarifa, sobreposição e entrada do cliente ficam com o contrato.

    A resposta traz `resultado.idCobranca`.
    """
    argumentos = [corpo.id_medidor, corpo.indice_leitura_inicial, corpo.indice_leitura_final, corpo.vencimento]
    return executar(
        requisicao,
        resposta,
        db,
        autenticado,
        ESPECIFICACOES[TipoOperacao.CRIAR_COBRANCA],
        argumentos,
        corpo.model_dump(by_alias=True),
        chave,
    )


@router.post("/cobrancas/{id_cobranca}/cancelar", response_model=OperacaoSaida, status_code=201)
def cancelar_cobranca(
    id_cobranca: IdCobranca,
    corpo: PedidoMotivo,
    requisicao: Request,
    resposta: Response,
    db: SessaoBanco,
    autenticado: Annotated[ContextoAutenticacao, Depends(exigir_permissao(Permissao.COBRANCAS_CANCELAR))],
    chave: ChaveIdempotencia,
) -> OperacaoSaida:
    """`cancelarCobranca`: só cobrança não paga, sem estorno; o motivo vai para o evento."""
    parametros = {"idCobranca": id_cobranca, **corpo.model_dump(by_alias=True)}
    return executar(
        requisicao,
        resposta,
        db,
        autenticado,
        ESPECIFICACOES[TipoOperacao.CANCELAR_COBRANCA],
        [id_cobranca, corpo.motivo],
        parametros,
        chave,
    )
