"""Redação de logs: segredos não chegam à saída."""

from __future__ import annotations

import logging

import pytest

from tcc_api.logging_config import REDACTED, RedactingFilter, RedactingFormatter, redact

KEY = "0x" + "ab" * 32


@pytest.mark.parametrize(
    "text",
    [
        "login password=hunter2 ok",
        '{"username": "alice", "password": "hunter2"}',
        "Authorization: Bearer abc.def.ghi",
        "cookie=__Host-session=abcdef",
        "csrf_token: 1234567890abcdef",
        "private_key=" + KEY,
        "chave solta " + KEY,
        "senha: hunter2",
    ],
)
def test_secrets_are_masked(text: str) -> None:
    masked = redact(text)
    for secret in ("hunter2", "abc.def.ghi", "abcdef", "1234567890abcdef", KEY, "ab" * 32):
        assert secret not in masked
    assert REDACTED in masked


def test_plain_text_is_untouched() -> None:
    message = "POST /api/v1/bills -> 201 (12.3 ms) request_id=abcdef12"
    assert redact(message) == message


def test_filter_formats_arguments_before_masking() -> None:
    record = logging.LogRecord("t", logging.INFO, __file__, 1, "tentativa com %s", ("password=hunter2",), None)
    assert RedactingFilter().filter(record)
    assert "hunter2" not in record.getMessage()
    assert record.args == ()


def test_formatter_masks_the_traceback() -> None:
    try:
        raise ValueError("falha com token=segredo123")
    except ValueError:
        import sys

        record = logging.LogRecord("t", logging.ERROR, __file__, 1, "erro", (), sys.exc_info())
    assert "segredo123" not in RedactingFormatter("%(message)s").format(record)
