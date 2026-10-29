"""Coerência entre as operações da API e o desenho de acesso do contrato."""

from __future__ import annotations

import pytest

from tcc_api.chain.abi import error_selectors, has_function, load_abi
from tcc_api.config import DEFAULT_ABI_PATH
from tcc_api.models import OperationKind
from tcc_api.security.rbac import Permission
from tcc_api.services.operations import CONTRACT_ERROR_STATUS, SPECS, failure_error, hash_request

ABI = load_abi(DEFAULT_ABI_PATH)
# Funções que continuam SÓ do owner no contrato (docs/contrato-inteligente.md): a API jamais deve tentar chamá-las.
OWNER_ONLY = {
    "pause",
    "unpause",
    "authorizeOracle",
    "revokeOracle",
    "authorizeOperator",
    "revokeOperator",
    "setDeviceIdentity",
    "setTariff",
}
# Erros que nenhuma operação do relayer consegue provocar (pertencem ao Oracle, ao pagamento ou à governança).
NOT_REACHABLE_BY_THE_RELAYER = {
    "OracleNotAuthorized",
    "SequenceNotIncreasing",
    "TimestampInvalid",
    "PowerFactorInvalid",
    "DataHashMismatch",
    "TamperAlreadyDetected",
    "DeviceAlreadyProvisioned",
    "PublicKeyAlreadyRegistered",
    "MeterAlreadyRegistered",
    "NotBillCustomer",
    "IncorrectPaymentAmount",
    "PaymentTransferFailed",
    "NotMeterCustomer",
    "ProposalChanged",
}


def test_every_relayed_function_exists_in_the_contract_and_none_is_owner_only() -> None:
    functions = {spec.function for spec in SPECS.values()}
    assert all(has_function(ABI, name) for name in functions)
    assert not functions & OWNER_ONLY, functions & OWNER_ONLY


def test_the_relayed_set_is_exactly_the_documented_one() -> None:
    assert {spec.function for spec in SPECS.values()} == {
        "registerMeter",
        "activateMeter",
        "deactivateMeter",
        "clearTamper",
        "setMeterFirmwareVersion",
        "setMeterCustomer",
        "proposeMeterCustomer",
        "cancelMeterCustomerChange",
        "applyMeterCustomerChange",
        "createBill",
        "cancelBill",
    }
    governance = {OperationKind.SET_TARIFF, OperationKind.AUTHORIZE_OPERATOR, OperationKind.REVOKE_OPERATOR}
    assert set(SPECS) == set(OperationKind) - governance
    assert all(spec.kind == kind for kind, spec in SPECS.items())


def test_the_permission_of_each_operation_matches_the_matrix() -> None:
    by_function = {spec.function: spec.permission for spec in SPECS.values()}
    assert by_function["registerMeter"] == Permission.METERS_REGISTER
    assert by_function["setMeterCustomer"] == Permission.CUSTOMER_ASSIGN
    assert by_function["createBill"] == Permission.BILLS_CREATE
    assert by_function["cancelBill"] == Permission.BILLS_CANCEL
    assert by_function["clearTamper"] == Permission.TAMPER_CLEAR
    assert by_function["setMeterFirmwareVersion"] == Permission.METERS_SET_FIRMWARE_VERSION
    assert {by_function[name] for name in ("activateMeter", "deactivateMeter")} == {Permission.METERS_SET_ACTIVE}
    assert {
        by_function[name] for name in ("proposeMeterCustomer", "cancelMeterCustomerChange", "applyMeterCustomerChange")
    } == {Permission.CUSTOMER_CHANGE}


def test_every_contract_error_has_an_http_mapping_or_is_unreachable_by_the_relayer() -> None:
    names = set(error_selectors(ABI).values())
    unmapped = names - set(CONTRACT_ERROR_STATUS) - NOT_REACHABLE_BY_THE_RELAYER
    assert not unmapped, f"erros do contrato sem decisão de HTTP (mapeie ou justifique): {sorted(unmapped)}"
    assert set(CONTRACT_ERROR_STATUS) <= names  # nada mapeado para um erro que não existe mais


def test_request_hash_is_stable_and_sensitive() -> None:
    kind = OperationKind.CREATE_BILL
    one = hash_request(kind, {"a": 1, "b": 2})
    assert hash_request(kind, {"b": 2, "a": 1}) == one
    assert hash_request(kind, {"a": 1, "b": 3}) != one
    assert hash_request(OperationKind.CANCEL_BILL, {"a": 1, "b": 2}) != one
    assert len(one) == 32


class _Failed:
    def __init__(self, code: str, contract_error: str | None) -> None:
        self.id = "00000000-0000-0000-0000-000000000000"
        self.error_code = code
        self.result = {"contractError": contract_error} if contract_error else None


@pytest.mark.parametrize(
    ("code", "contract_error", "status", "error_code"),
    [
        ("simulation_reverted", "DeviceAlreadyRegistered", 409, "contract_revert"),
        ("simulation_reverted", "InvalidMeter", 404, "contract_revert"),
        ("simulation_reverted", "ZeroValue", 422, "contract_revert"),
        ("simulation_reverted", "UmErroNovoQueNinguemMapeou", 422, "contract_revert"),
        ("simulation_reverted", "NotOperator", 503, "relayer_not_authorized"),
        ("reverted", "NotOwner", 503, "relayer_not_authorized"),
        ("insufficient_funds", None, 503, "relayer_without_funds"),
        ("dropped", None, 409, "operation_failed"),
        ("chain_reset", None, 409, "operation_failed"),
    ],
)
def test_failure_mapping(code: str, contract_error: str | None, status: int, error_code: str) -> None:
    error = failure_error(_Failed(code, contract_error))  # type: ignore[arg-type]
    assert (error.status_code, error.code) == (status, error_code)
    assert error.details is not None
    assert "operationId" in error.details
