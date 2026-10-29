"""ABI do EnergyRegistry (a mesma de `packages/abi`) e decodificação dos erros customizados do contrato."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from eth_utils.crypto import keccak

AbiEntries = list[dict[str, Any]]


def load_abi(path: Path) -> AbiEntries:
    entries = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(entries, list):
        raise ValueError(f"ABI inválida em {path}: esperado uma lista")
    return entries


def _signature(entry: dict[str, Any]) -> str:
    types = []
    for item in entry.get("inputs", []):
        if item["type"].startswith("tuple"):
            raise ValueError(f"erro com tupla não suportado: {entry['name']}")
        types.append(item["type"])
    return f"{entry['name']}({','.join(types)})"


def error_selectors(abi: AbiEntries) -> dict[str, str]:
    """Mapa seletor (0x + 8 dígitos) -> nome do erro, para traduzir o `revert` que o nó devolve."""
    return {
        "0x" + keccak(text=_signature(entry))[:4].hex(): entry["name"] for entry in abi if entry.get("type") == "error"
    }


def has_function(abi: AbiEntries, name: str) -> bool:
    return any(entry.get("type") == "function" and entry.get("name") == name for entry in abi)
