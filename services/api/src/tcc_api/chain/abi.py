"""ABI do RegistroEnergia (a mesma de `packages/abi`) e decodificação dos erros customizados do contrato."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from eth_utils.crypto import keccak

EntradasAbi = list[dict[str, Any]]


def carregar_abi(path: Path) -> EntradasAbi:
    entradas = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(entradas, list):
        raise ValueError(f"ABI inválida em {path}: esperado uma lista")
    return entradas


def _assinatura(entry: dict[str, Any]) -> str:
    tipos = []
    for item in entry.get("inputs", []):
        if item["type"].startswith("tuple"):
            raise ValueError(f"erro com tupla não suportado: {entry['name']}")
        tipos.append(item["type"])
    return f"{entry['name']}({','.join(tipos)})"


def seletores_erro(abi: EntradasAbi) -> dict[str, str]:
    """Mapa seletor (0x + 8 dígitos) -> nome do erro, para traduzir o `revert` que o nó devolve."""
    return {
        "0x" + keccak(text=_assinatura(entry))[:4].hex(): entry["name"] for entry in abi if entry.get("type") == "error"
    }


def has_funcao(abi: EntradasAbi, name: str) -> bool:
    return any(entry.get("type") == "function" and entry.get("name") == name for entry in abi)
