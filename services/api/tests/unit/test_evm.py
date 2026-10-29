"""Endereços: checksum EIP-55 exigido em caixa mista (o `is_address` do eth_utils não o exige)."""

from __future__ import annotations

import pytest

from tcc_api.evm import checksum_address

GOOD = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"


def test_accepts_a_correct_checksum_and_all_lower_or_upper_case() -> None:
    assert checksum_address(GOOD) == GOOD
    assert checksum_address(GOOD.lower()) == GOOD
    assert checksum_address("0x" + GOOD[2:].upper()) == GOOD


@pytest.mark.parametrize(
    ("value", "fragment"),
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
def test_rejects_typos_and_non_addresses(value: object, fragment: str) -> None:
    with pytest.raises(ValueError, match=fragment):
        checksum_address(value)
