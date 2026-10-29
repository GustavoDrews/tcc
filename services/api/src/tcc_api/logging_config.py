"""Logs com redação: senha, token, cookie, chave e cabeçalho de autorização nunca devem chegar ao log."""

from __future__ import annotations

import logging
import re

REDACTED = "[REDACTED]"

# chave (senha, token, ...) seguida de ":" ou "=" e do valor; cobre JSON, query string e repr de dicionário.
_SENSITIVE_PAIR = re.compile(
    r"""(?ix)
    (password|passwd|senha|token|secret|authorization|cookie|csrf|private[_-]?key|api[_-]?key)
    (["']?\s*[:=]\s*["']?)
    ([^\s,;"'}\]]+)
    """
)
# Credencial depois do esquema de autorização ("Bearer abc", "Basic abc"), mesmo sem a palavra Authorization.
_AUTH_SCHEME = re.compile(r"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+")
# Chave privada hexadecimal solta (64 dígitos), com ou sem 0x.
_BARE_PRIVATE_KEY = re.compile(r"\b(?:0x)?[0-9a-fA-F]{64}\b")


def redact(text: str) -> str:
    text = _AUTH_SCHEME.sub(lambda match: f"{match.group(1)} {REDACTED}", text)
    text = _SENSITIVE_PAIR.sub(lambda match: f"{match.group(1)}{match.group(2)}{REDACTED}", text)
    # Um hash de transação também tem 64 dígitos; mascarar a mais é o lado seguro.
    return _BARE_PRIVATE_KEY.sub(REDACTED, text)


class RedactingFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        try:
            record.msg = redact(record.getMessage())
        except Exception:
            record.msg = "[mensagem de log ilegível]"
        record.args = ()
        return True


class RedactingFormatter(logging.Formatter):
    """Também mascara o traceback, que o filtro de mensagem não alcança."""

    def format(self, record: logging.LogRecord) -> str:
        return redact(super().format(record))


def configure_logging(level: str) -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(RedactingFormatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
    handler.addFilter(RedactingFilter())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(level.upper())
