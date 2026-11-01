"""Histórico das operações: quem pediu, o quê, e a transação correspondente."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request

from tcc_api.dependencias import ContextoAutenticacao, SessaoBanco, exigir_alguma_permissao
from tcc_api.esquemas import OperacaoSaida
from tcc_api.modelos import EstadoOperacao, TipoOperacao
from tcc_api.security.rbac import Permissao
from tcc_api.services import operacoes as servico_operacoes

router = APIRouter(prefix="/api/v1", tags=["operacoes"])
# Quem tem `operacoes.ler_todas` vê tudo; quem só tem `operacoes.ler_proprias` vê as próprias.
Leitor = Annotated[
    ContextoAutenticacao,
    Depends(exigir_alguma_permissao(Permissao.OPERACOES_LER_TODAS, Permissao.OPERACOES_LER_PROPRIAS)),
]


@router.get("/operacoes", response_model=list[OperacaoSaida])
def listar_operacoes(
    db: SessaoBanco,
    autenticado: Leitor,
    tipo: TipoOperacao | None = None,
    estado: EstadoOperacao | None = None,
    solicitado_por: Annotated[uuid.UUID | None, Query(alias="solicitadoPor")] = None,
    antes: datetime | None = None,
    limite: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[OperacaoSaida]:
    return servico_operacoes.listar_operacoes(
        db, autenticado, tipo=tipo, estado=estado, solicitado_por=solicitado_por, antes=antes, limite=limite
    )


@router.get("/operacoes/{id_operacao}", response_model=OperacaoSaida)
def get_operacao(id_operacao: uuid.UUID, requisicao: Request, db: SessaoBanco, autenticado: Leitor) -> OperacaoSaida:
    """Se a operação ainda está em aberto, reconcilia com a cadeia antes de responder."""
    return servico_operacoes.get_operacao(requisicao, db, autenticado, id_operacao)
