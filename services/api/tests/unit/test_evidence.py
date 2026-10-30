"""Verificador de transações de governança, com um nó de mentira: cada recusa tem o seu motivo."""

from __future__ import annotations

from typing import Any

import pytest

from tcc_api.chain.evidence import EvidenceError, verify_governance_transaction
from tcc_api.models import OperationKind

REGISTRY = "0x5FbDB2315678afecb367f032d93F642f64180aa3"
OWNER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
OPERATOR = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
HASH = "0x" + "ab" * 32


class _Function:
    def __init__(self, name: str) -> None:
        self.fn_name = name


class _Contract:
    def __init__(self, name: str | None, arguments: dict[str, Any], *, broken: bool = False) -> None:
        self._decoded = (_Function(name or ""), arguments)
        self._broken = broken

    def decode_function_input(self, data: Any) -> Any:
        if self._broken:
            raise ValueError("entrada desconhecida")
        return self._decoded


class _Chain:
    address = REGISTRY

    def __init__(self, **parts: Any) -> None:
        self._tx = parts.get("tx", {"to": REGISTRY, "from": OWNER, "input": "0x"})
        self._receipt = parts.get("receipt", {"status": 1, "blockNumber": 7})
        self._owner = parts.get("owner", OWNER)
        self._events = parts.get("events", {})
        self.contract = parts.get("contract", _Contract("authorizeOperator", {"operator": OPERATOR}))

    def transaction(self, _hash: str) -> Any:
        return self._tx

    def receipt(self, _hash: str) -> Any:
        return self._receipt

    def owner(self) -> str:
        return self._owner

    def events(self, _receipt: Any, name: str) -> list[dict[str, Any]]:
        return self._events.get(name, [])


def _verify(**parts: Any) -> Any:
    return verify_governance_transaction(_Chain(**parts), HASH)  # type: ignore[arg-type]


def test_authorize_operator_is_accepted_with_its_event() -> None:
    evidence = _verify(
        events={"OperatorAuthorized": [{"operator": OPERATOR.lower()}]}
    )  # caixa diferente: mesmo endereço
    assert evidence.kind == OperationKind.AUTHORIZE_OPERATOR
    assert evidence.params == {"address": OPERATOR}
    assert (evidence.block_number, evidence.signer) == (7, OWNER)


def test_revoke_operator_and_set_tariff_are_accepted() -> None:
    revoke = _verify(
        contract=_Contract("revokeOperator", {"operator": OPERATOR}),
        events={"OperatorRevoked": [{"operator": OPERATOR}]},
    )
    assert revoke.kind == OperationKind.REVOKE_OPERATOR
    tariff = _verify(
        contract=_Contract("setTariff", {"weiPerWh": 2 * 10**12}), events={"TariffUpdated": [{"weiPerWh": 2 * 10**12}]}
    )
    assert tariff.kind == OperationKind.SET_TARIFF
    assert tariff.params == {"weiPerWh": str(2 * 10**12)}


@pytest.mark.parametrize(
    ("parts", "code"),
    [
        ({"tx": None}, "transaction_not_confirmed"),
        ({"receipt": None}, "transaction_not_confirmed"),
        ({"receipt": {"status": 0, "blockNumber": 1}}, "transaction_failed"),
        ({"tx": {"to": None, "from": OWNER, "input": "0x"}}, "unsupported_transaction"),
        ({"tx": {"to": OPERATOR, "from": OWNER, "input": "0x"}}, "unsupported_transaction"),
        ({"tx": {"to": REGISTRY, "from": OPERATOR, "input": "0x"}}, "not_owner_transaction"),
        ({"contract": _Contract(None, {}, broken=True)}, "unsupported_transaction"),
        ({"contract": _Contract("registerMeter", {})}, "unsupported_transaction"),
        ({"contract": _Contract("pause", {})}, "unsupported_transaction"),
        ({"events": {}}, "unsupported_transaction"),  # função certa, mas o efeito não aparece nos eventos
        (
            {"events": {"OperatorAuthorized": [{"operator": "0x" + "11" * 20}]}},
            "unsupported_transaction",
        ),  # outro endereço
    ],
)
def test_every_refusal_has_its_own_reason(parts: dict[str, Any], code: str) -> None:
    with pytest.raises(EvidenceError) as error:
        _verify(**parts)
    assert error.value.code == code
