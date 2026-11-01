"""Logs com redação: senha, token, cookie, chave e cabeçalho de autorização nunca devem chegar ao log."""

from __future__ import annotations

import logging
import re

OCULTO = "[OCULTO]"

# chave (senha, token, ...) seguida de ":" ou "=" e do valor; cobre JSON, query string e repr de dicionário.
_PAR_SENSIVEL = re.compile(
    r"""(?ix)
    (senha|passwd|senha|token|secret|authorization|cookie|csrf|private[_-]?chave|api[_-]?chave)
    (["']?\s*[:=]\s*["']?)
    ([^\s,;"'}\]]+)
    """
)
# Credencial depois do esquema de autorização ("Bearer abc", "Basic abc"), mesmo sem a palavra Authorization.
_ESQUEMA_AUTENTICACAO = re.compile(r"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+")
# Chave privada hexadecimal solta (64 dígitos), com ou sem 0x.
_CHAVE_PRIVADA_SOLTA = re.compile(r"\b(?:0x)?[0-9a-fA-F]{64}\b")


def ocultar(text: str) -> str:
    text = _ESQUEMA_AUTENTICACAO.sub(lambda match: f"{match.group(1)} {OCULTO}", text)
    text = _PAR_SENSIVEL.sub(lambda match: f"{match.group(1)}{match.group(2)}{OCULTO}", text)
    # Um hash de transação também tem 64 dígitos; mascarar a mais é o lado seguro.
    return _CHAVE_PRIVADA_SOLTA.sub(OCULTO, text)


class FiltroOcultacao(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        try:
            record.msg = ocultar(record.getMessage())
        except Exception:
            record.msg = "[mensagem de log ilegível]"
        record.args = ()
        return True


class FormatadorOcultacao(logging.Formatter):
    """Também mascara o traceback, que o filtro de mensagem não alcança."""

    def format(self, record: logging.LogRecord) -> str:
        return ocultar(super().format(record))


def configurar_logs(level: str) -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(FormatadorOcultacao("%(asctime)s %(levelname)s %(name)s %(message)s"))
    handler.addFilter(FiltroOcultacao())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(level.upper())
