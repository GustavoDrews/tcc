"""Carrega a chave operacional do relayer. A chave nunca é impressa, logada nem gravada; só o endereço é público."""

from __future__ import annotations

import re

from eth_account import Account
from eth_account.signers.local import LocalAccount

from tcc_api.config import Configuracao

_CHAVE = re.compile(r"^(0x)?[0-9a-fA-F]{64}$")


class ErroChaveRelayer(RuntimeError):
    """Chave ausente ou malformada. A mensagem nunca contém a chave."""


def carregar_conta_relayer(configuracao: Configuracao) -> LocalAccount:
    if configuracao.chave_privada_relayer_arquivo is not None:
        try:
            bruto = configuracao.chave_privada_relayer_arquivo.read_text(encoding="utf-8").strip()
        except OSError as erro:
            raise ErroChaveRelayer("não foi possível ler o arquivo da chave do relayer") from erro
    elif configuracao.chave_privada_relayer is not None:
        bruto = configuracao.chave_privada_relayer.get_secret_value().strip()
    else:
        raise ErroChaveRelayer("a chave do relayer não está configurada")
    if not _CHAVE.match(bruto):
        raise ErroChaveRelayer("a chave do relayer deve ter 32 bytes em hexadecimal")
    account: LocalAccount = Account.from_key(bruto)
    return account
