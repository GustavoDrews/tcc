"""Evidência de uma transação de governança assinada pelo owner no navegador.

O administrador informa o hash; a API não confia nele: confere no nó que a transação foi minerada com sucesso, que
foi enviada pelo owner ao contrato, que a função é de governança e que o evento esperado foi emitido com os mesmos
argumentos. A chave do owner nunca passa por aqui.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from eth_utils.address import is_same_address

from tcc_api.chain.client import ChainClient
from tcc_api.models import OperationKind

# função -> (tipo da operação, evento que prova o efeito, argumento da função, argumento do evento)
GOVERNANCE_FUNCTIONS: dict[str, tuple[OperationKind, str, str, str]] = {
    "setTariff": (OperationKind.SET_TARIFF, "TariffUpdated", "weiPerWh", "weiPerWh"),
    "authorizeOperator": (OperationKind.AUTHORIZE_OPERATOR, "OperatorAuthorized", "operator", "operator"),
    "revokeOperator": (OperationKind.REVOKE_OPERATOR, "OperatorRevoked", "operator", "operator"),
}


class EvidenceError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class GovernanceEvidence:
    kind: OperationKind
    params: dict[str, Any]
    block_number: int
    signer: str


def _same(left: Any, right: Any) -> bool:
    if isinstance(left, str) and isinstance(right, str) and left.startswith("0x") and right.startswith("0x"):
        return bool(is_same_address(left, right))
    return bool(left == right)


def verify_governance_transaction(chain: ChainClient, tx_hash: str) -> GovernanceEvidence:
    transaction = chain.transaction(tx_hash)
    receipt = chain.receipt(tx_hash)
    if transaction is None or receipt is None:
        raise EvidenceError("transaction_not_confirmed", "Transação não encontrada ou ainda não confirmada.")
    if receipt["status"] != 1:
        raise EvidenceError("transaction_failed", "A transação foi revertida e não teve efeito.")
    target = transaction["to"]
    if target is None or not is_same_address(target, chain.address):
        raise EvidenceError("unsupported_transaction", "A transação não é uma chamada ao contrato do registro.")
    owner = chain.owner()
    if not is_same_address(transaction["from"], owner):
        raise EvidenceError("not_owner_transaction", "A transação não foi enviada pela carteira do owner do contrato.")

    try:
        function, arguments = chain.contract.decode_function_input(transaction["input"])
    except Exception as error:
        raise EvidenceError("unsupported_transaction", "Não foi possível identificar a função chamada.") from error
    spec = GOVERNANCE_FUNCTIONS.get(function.fn_name)
    if spec is None:
        raise EvidenceError("unsupported_transaction", "Só tarifa e autorização de operadores são registradas aqui.")
    kind, event_name, function_argument, event_argument = spec

    value = arguments[function_argument]
    if not any(_same(event.get(event_argument), value) for event in chain.events(receipt, event_name)):
        raise EvidenceError("unsupported_transaction", "O efeito esperado não aparece nos eventos da transação.")

    params: dict[str, Any] = {"weiPerWh": str(value)} if kind == OperationKind.SET_TARIFF else {"address": str(value)}
    return GovernanceEvidence(kind=kind, params=params, block_number=int(receipt["blockNumber"]), signer=str(owner))
