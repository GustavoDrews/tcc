"""Endereços EVM validados com rigor.

`eth_utils.is_address` aceita um endereço de caixa mista com checksum ERRADO; a checagem EIP-55 existe justamente para
pegar erro de digitação, então ela é exigida aqui.
"""

from __future__ import annotations

from eth_utils.address import is_address, is_checksum_address, to_checksum_address

ZERO_ADDRESS = "0x" + "0" * 40


def checksum_address(value: object) -> str:
    """Endereço no formato EIP-55. Aceita tudo minúsculo ou maiúsculo; caixa mista precisa ter o checksum certo.

    @raises ValueError se não for um endereço, tiver checksum errado ou for o endereço zero.
    """
    if not isinstance(value, str) or not value.startswith("0x") or not is_address(value):
        raise ValueError("endereço EVM inválido (use 0x + 40 hexadecimais)")
    digits = value[2:]
    if digits not in (digits.lower(), digits.upper()) and not is_checksum_address(value):
        raise ValueError("o checksum do endereço não confere: confira cada caractere")
    if value.lower() == ZERO_ADDRESS:
        raise ValueError("o endereço zero não é permitido")
    return str(to_checksum_address(value))
