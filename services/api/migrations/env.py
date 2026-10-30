"""Ambiente do Alembic.

A URL vem de API_MIGRATOR_DATABASE_URL, o papel dono do esquema. Não existe valor padrão: sem a variável o comando
para, para nunca migrar um banco por engano.
"""

from __future__ import annotations

import os

from alembic import context
from sqlalchemy import create_engine, pool

from tcc_api.models import Base

target_metadata = Base.metadata


def run_migrations_online() -> None:
    url = os.environ.get("API_MIGRATOR_DATABASE_URL")
    if not url:
        raise RuntimeError("API_MIGRATOR_DATABASE_URL não definida: as migrações usam o papel dono do esquema.")
    engine = create_engine(url, poolclass=pool.NullPool)
    with engine.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata, compare_type=True)
        with context.begin_transaction():
            context.run_migrations()
    engine.dispose()


if context.is_offline_mode():
    raise RuntimeError("Modo offline não suportado: a migração confere o papel de aplicação no banco.")
run_migrations_online()
