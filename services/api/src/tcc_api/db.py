"""Acesso ao PostgreSQL: engine, fábrica de sessões e dependência do FastAPI."""

from __future__ import annotations

from collections.abc import Iterator

from fastapi import Request
from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import Session, sessionmaker


def create_db_engine(database_url: str) -> Engine:
    return create_engine(database_url, pool_pre_ping=True, pool_size=5, max_overflow=5)


def create_session_factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(engine, expire_on_commit=False)


def get_db(request: Request) -> Iterator[Session]:
    """Uma sessão por requisição. Quem escreve confirma (`commit`) de forma explícita; o resto é descartado."""
    factory: sessionmaker[Session] = request.app.state.session_factory
    with factory() as session:
        yield session
