"""Carrega a chave operacional do relayer. A chave nunca é impressa, logada nem gravada; só o endereço é público."""

from __future__ import annotations

import re

from eth_account import Account
from eth_account.signers.local import LocalAccount

from tcc_api.config import Settings

_KEY = re.compile(r"^(0x)?[0-9a-fA-F]{64}$")


class RelayerKeyError(RuntimeError):
    """Chave ausente ou malformada. A mensagem nunca contém a chave."""


def load_relayer_account(settings: Settings) -> LocalAccount:
    if settings.relayer_private_key_file is not None:
        try:
            raw = settings.relayer_private_key_file.read_text(encoding="utf-8").strip()
        except OSError as error:
            raise RelayerKeyError("não foi possível ler o arquivo da chave do relayer") from error
    elif settings.relayer_private_key is not None:
        raw = settings.relayer_private_key.get_secret_value().strip()
    else:
        raise RelayerKeyError("a chave do relayer não está configurada")
    if not _KEY.match(raw):
        raise RelayerKeyError("a chave do relayer deve ter 32 bytes em hexadecimal")
    account: LocalAccount = Account.from_key(raw)
    return account
