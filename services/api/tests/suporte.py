"""Apoio dos testes: guarda do banco de teste e execução do Alembic.

As suítes de integração NUNCA usam API_URL_BANCO: o banco vem de TESTE_URL_BANCO (sem valor padrão), precisa
terminar em `_test` e ficar em máquina local. Assim um teste não encosta em dados reais.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy.engine import URL, make_url

RAIZ_API = Path(__file__).resolve().parents[1]
RAIZ_REPO = RAIZ_API.parents[1]
HOSTS_LOCAIS = {"127.0.0.1", "localhost", "::1"}


class BancoTesteInseguro(RuntimeError):
    pass


def exigir_banco_teste(url_bruta: str | None) -> URL:
    """Valida a URL de teste ou levanta `BancoTesteInseguro` explicando o motivo."""
    if not url_bruta:
        raise BancoTesteInseguro(
            "TESTE_URL_BANCO não definida. Suba um PostgreSQL efêmero "
            "(ex.: docker run --rm postgres:18 em porta alta) e exporte a URL de um banco cujo nome termine em _test."
        )
    url = make_url(url_bruta)
    if url.drivername != "postgresql+psycopg":
        raise BancoTesteInseguro("TESTE_URL_BANCO deve usar o driver postgresql+psycopg.")
    if not url.database or not url.database.endswith("_test"):
        raise BancoTesteInseguro("O nome do banco de teste deve terminar em _test.")
    if url.host not in HOSTS_LOCAIS:
        raise BancoTesteInseguro("O banco de teste precisa estar na máquina local (127.0.0.1/localhost).")
    return url


def exigir_anvil_teste(url_bruta: str | None) -> str:
    """Anvil efêmero obrigatório e nunca a porta 8545 (a do nó de desenvolvimento)."""
    if not url_bruta:
        raise BancoTesteInseguro("TESTE_URL_RPC_ANVIL não definida (use um Anvil efêmero, ex.: anvil --port 18545).")
    url = make_url(url_bruta.replace("http://", "x://", 1).replace("https://", "x://", 1))
    if url.port == 8545:
        raise BancoTesteInseguro("A porta 8545 é do nó de desenvolvimento: use um Anvil efêmero em outra porta.")
    return url_bruta


@contextmanager
def _ambiente(**values: str) -> Iterator[None]:
    anterior = {chave: os.environ.get(chave) for chave in values}
    os.environ.update(values)
    try:
        yield
    finally:
        for chave, antigo in anterior.items():
            if antigo is None:
                os.environ.pop(chave, None)
            else:
                os.environ[chave] = antigo


def rodar_alembic(action: str, *argumentos: str, url_admin: str, papel_app: str) -> None:
    """Executa um comando do Alembic (upgrade, downgrade, check) como o papel dono do esquema."""
    config = Config(str(RAIZ_API / "alembic.ini"))
    with _ambiente(API_URL_BANCO_MIGRADOR=url_admin, API_PAPEL_APP=papel_app):
        getattr(command, action)(config, *argumentos)
