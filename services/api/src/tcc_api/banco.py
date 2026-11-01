"""Acesso ao PostgreSQL: engine, fábrica de sessões e dependência do FastAPI."""

from __future__ import annotations

from collections.abc import Iterator

from fastapi import Request
from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import Session, sessionmaker


def criar_engine_banco(url_banco: str) -> Engine:
    return create_engine(url_banco, pool_pre_ping=True, pool_size=5, max_overflow=5)


def criar_fabrica_sessoes(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(engine, expire_on_commit=False)


def get_banco(requisicao: Request) -> Iterator[Session]:
    """Uma sessão por requisição. Quem escreve confirma (`commit`) de forma explícita; o resto é descartado."""
    factory: sessionmaker[Session] = requisicao.app.state.fabrica_sessoes
    with factory() as sessao:
        yield sessao
