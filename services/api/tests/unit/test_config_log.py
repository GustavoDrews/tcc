"""Redação de logs: segredos não chegam à saída."""

from __future__ import annotations

import logging

import pytest

from tcc_api.config_log import OCULTO, FiltroOcultacao, FormatadorOcultacao, ocultar

CHAVE = "0x" + "ab" * 32


@pytest.mark.parametrize(
    "text",
    [
        "login senha=hunter2 ok",
        '{"usuario": "alice", "senha": "hunter2"}',
        "Authorization: Bearer abc.def.ghi",
        "cookie=__Host-sessao=abcdef",
        "token_csrf: 1234567890abcdef",
        "private_key=" + CHAVE,
        "chave solta " + CHAVE,
        "senha: hunter2",
    ],
)
def test_segredos_sao_ocultados(text: str) -> None:
    masked = ocultar(text)
    for secret in ("hunter2", "abc.def.ghi", "abcdef", "1234567890abcdef", CHAVE, "ab" * 32):
        assert secret not in masked
    assert OCULTO in masked


def test_texto_comum_fica_intacto() -> None:
    message = "POST /api/v1/cobrancas -> 201 (12.3 ms) id_requisicao=abcdef12"
    assert ocultar(message) == message


def test_filtro_formata_os_argumentos_antes_de_ocultar() -> None:
    registro = logging.LogRecord("t", logging.INFO, __file__, 1, "tentativa com %s", ("senha=hunter2",), None)
    assert FiltroOcultacao().filter(registro)
    assert "hunter2" not in registro.getMessage()
    assert registro.args == ()


def test_formatador_oculta_o_traceback() -> None:
    try:
        raise ValueError("falha com token=segredo123")
    except ValueError:
        import sys

        registro = logging.LogRecord("t", logging.ERROR, __file__, 1, "erro", (), sys.exc_info())
    assert "segredo123" not in FormatadorOcultacao("%(message)s").format(registro)
