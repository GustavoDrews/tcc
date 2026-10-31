"""Texto em `bytes32` igual ao dos dados iniciais (`bytes32("DEMO-001")`), do dApp (`stringToHex(size: 32)`) e do
Oracle: UTF-8 alinhado à esquerda e completado com zeros."""

from __future__ import annotations

import re

# Mesmo padrão do Oracle (services/oracle/src/validacao.ts); um ID fora dele seria recusado na ativação.
PADRAO_ID_DISPOSITIVO = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$")


def texto_para_bytes32(value: str) -> bytes:
    bruto = value.encode("utf-8")
    if not 1 <= len(bruto) <= 32:
        raise ValueError("o texto precisa ter de 1 a 32 bytes em UTF-8")
    if any(byte < 0x20 or byte == 0x7F for byte in bruto):
        raise ValueError("o texto não pode ter caracteres de controle")
    return bruto.ljust(32, b"\0")
