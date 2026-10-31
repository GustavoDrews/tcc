"""Endereços: checksum EIP-55 exigido em caixa mista (o `is_address` do eth_utils não o exige)."""

from __future__ import annotations

import pytest

from tcc_api.evm import endereco_checksum

GOOD = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"


def test_aceita_checksum_certo_e_tudo_minusculo_ou_maiusculo() -> None:
    assert endereco_checksum(GOOD) == GOOD
    assert endereco_checksum(GOOD.lower()) == GOOD
    assert endereco_checksum("0x" + GOOD[2:].upper()) == GOOD


@pytest.mark.parametrize(
    ("value", "trecho"),
    [
        ("0x70997970c51812dc3A010C7d01b50e0d17dc79C8", "checksum"),  # um 'C' virou 'c'
        ("0xAbCdEf0123456789aBcDeF0123456789AbCdEf01", "checksum"),
        ("0x" + "0" * 40, "zero"),
        ("0x123", "inválido"),
        ("70997970C51812dc3A010C7d01b50e0d17dc79C8", "inválido"),
        ("0xZZ997970C51812dc3A010C7d01b50e0d17dc79C8", "inválido"),
        ("", "inválido"),
        (None, "inválido"),
        (123, "inválido"),
    ],
)
def test_recusa_erro_de_digitacao_e_nao_endereco(value: object, trecho: str) -> None:
    with pytest.raises(ValueError, match=trecho):
        endereco_checksum(value)
