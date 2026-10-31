"""Leitura da trilha de auditoria (somente `auditoria.ler`)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select

from tcc_api.dependencias import ContextoAutenticacao, SessaoBanco, exigir_permissao
from tcc_api.esquemas import EventoAuditoriaSaida
from tcc_api.modelos import EventoAuditoria, ResultadoAuditoria
from tcc_api.security.rbac import Permissao

router = APIRouter(prefix="/api/v1", tags=["auditoria"])
Leitor = Annotated[ContextoAutenticacao, Depends(exigir_permissao(Permissao.AUDITORIA_LER))]


@router.get("/eventos-auditoria", response_model=list[EventoAuditoriaSaida])
def listar_eventos_auditoria(
    db: SessaoBanco,
    _: Leitor,
    tipo_evento: Annotated[str | None, Query(alias="tipoEvento", max_length=60)] = None,
    id_usuario_ator: Annotated[uuid.UUID | None, Query(alias="idUsuarioAtor")] = None,
    resultado: ResultadoAuditoria | None = None,
    desde: datetime | None = None,
    ate: datetime | None = None,
    antes_do_id: Annotated[int | None, Query(alias="antesDoId", ge=1)] = None,
    limite: Annotated[int, Query(ge=1, le=500)] = 100,
) -> list[EventoAuditoriaSaida]:
    """Mais recentes primeiro. Paginação por chave: passe o menor `id` recebido em `beforeId`."""
    consulta = select(EventoAuditoria).order_by(EventoAuditoria.id.desc()).limit(limite)
    if tipo_evento:
        consulta = consulta.where(EventoAuditoria.tipo_evento == tipo_evento)
    if id_usuario_ator:
        consulta = consulta.where(EventoAuditoria.id_usuario_ator == id_usuario_ator)
    if resultado:
        consulta = consulta.where(EventoAuditoria.resultado == resultado)
    if desde:
        consulta = consulta.where(EventoAuditoria.ocorrido_em >= desde)
    if ate:
        consulta = consulta.where(EventoAuditoria.ocorrido_em < ate)
    if antes_do_id:
        consulta = consulta.where(EventoAuditoria.id < antes_do_id)
    return [EventoAuditoriaSaida.model_validate(evento) for evento in db.scalars(consulta)]
