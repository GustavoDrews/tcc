"""Codificação de textos em `bytes32`, idêntica à do Seed (`bytes32("DEMO-001")`), do dApp (`stringToHex(size: 32)`)
e do Oracle: UTF-8 alinhado à esquerda e preenchido com zeros à direita."""

from __future__ import annotations

import re

# Mesmo padrão do Oracle (services/oracle/src/validation.ts): um ID fora dele seria recusado no enrollment do medidor.
DEVICE_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$")


def text_to_bytes32(value: str) -> bytes:
    raw = value.encode("utf-8")
    if not 1 <= len(raw) <= 32:
        raise ValueError("o texto precisa ter de 1 a 32 bytes em UTF-8")
    if any(byte < 0x20 or byte == 0x7F for byte in raw):
        raise ValueError("o texto não pode ter caracteres de controle")
    return raw.ljust(32, b"\0")
