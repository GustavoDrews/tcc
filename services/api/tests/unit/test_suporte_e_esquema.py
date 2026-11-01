"""Guardas dos testes de integração e coerência entre o código e as migrações."""

from __future__ import annotations

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory

from tcc_api.versao_esquema import REVISAO_ESPERADA
from tests.suporte import RAIZ_API, BancoTesteInseguro, exigir_anvil_teste, exigir_banco_teste

SAFE = "postgresql+psycopg://postgres:x@127.0.0.1:55432/tcc_api_test"


def test_revisao_esperada_e_a_cabeca_das_migracoes() -> None:
    script = ScriptDirectory.from_config(Config(str(RAIZ_API / "alembic.ini")))
    assert script.get_heads() == [REVISAO_ESPERADA]


def test_url_segura_e_aceita() -> None:
    assert exigir_banco_teste(SAFE).database == "tcc_api_test"


@pytest.mark.parametrize(
    ("bruto", "message"),
    [
        (None, "TESTE_URL_BANCO não definida"),
        ("", "TESTE_URL_BANCO não definida"),
        ("postgresql://postgres:x@127.0.0.1/tcc_api_test", "driver postgresql\\+psycopg"),
        ("postgresql+psycopg://postgres:x@127.0.0.1/tcc", "terminar em _test"),
        ("postgresql+psycopg://postgres:x@db.exemplo.test/tcc_api_test", "máquina local"),
    ],
)
def test_urls_inseguras_sao_recusadas(bruto: str | None, message: str) -> None:
    with pytest.raises(BancoTesteInseguro, match=message):
        exigir_banco_teste(bruto)


def test_porta_do_no_de_desenvolvimento_e_recusada() -> None:
    with pytest.raises(BancoTesteInseguro, match="8545"):
        exigir_anvil_teste("http://127.0.0.1:8545")
    assert exigir_anvil_teste("http://127.0.0.1:18545") == "http://127.0.0.1:18545"
    with pytest.raises(BancoTesteInseguro, match="não definida"):
        exigir_anvil_teste(None)
