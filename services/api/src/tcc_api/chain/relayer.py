"""A conta operacional do relayer. Só o endereço é público; a chave fica dentro do objeto de conta e nunca é exposta."""

from __future__ import annotations

from dataclasses import dataclass

from eth_account.signers.local import LocalAccount


@dataclass(frozen=True)
class Relayer:
    account: LocalAccount

    @property
    def endereco(self) -> str:
        return str(self.account.address)

    def __repr__(self) -> str:
        return f"Relayer(endereco={self.endereco})"
