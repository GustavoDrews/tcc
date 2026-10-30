"""A API só fala com o nó por métodos permitidos: contas desbloqueadas e comandos de administração ficam fora."""

from __future__ import annotations

from typing import Any

import pytest
from web3 import Web3

from tcc_api.chain.abi import error_selectors, has_function, load_abi
from tcc_api.chain.client import ALLOWED_RPC_METHODS, ChainUnavailable, GuardedHTTPProvider, RpcMethodNotAllowed
from tcc_api.chain.encoding import text_to_bytes32
from tcc_api.config import DEFAULT_ABI_PATH

DEAD_NODE = "http://127.0.0.1:1"


def _w3() -> Web3:
    return Web3(GuardedHTTPProvider(DEAD_NODE))


@pytest.mark.parametrize(
    "call",
    [
        lambda w3: w3.eth.accounts,
        lambda w3: w3.provider.make_request("eth_sendTransaction", []),
        lambda w3: w3.provider.make_request("eth_sign", []),
        lambda w3: w3.provider.make_request("anvil_impersonateAccount", ["0x" + "11" * 20]),
        lambda w3: w3.provider.make_request("anvil_setBalance", ["0x" + "11" * 20, "0x1"]),
        lambda w3: w3.provider.make_request("evm_increaseTime", [10]),
        lambda w3: w3.provider.make_request("debug_traceTransaction", []),
    ],
)
def test_forbidden_methods_are_refused_before_touching_the_network(call: Any) -> None:
    with pytest.raises(RpcMethodNotAllowed):
        call(_w3())


def test_batch_requests_are_refused() -> None:
    with pytest.raises(RpcMethodNotAllowed):
        _w3().provider.make_batch_request([("eth_chainId", [])])


@pytest.mark.parametrize("method", sorted(ALLOWED_RPC_METHODS))
def test_every_allowed_method_reaches_the_network_layer(method: str) -> None:
    # O nó não existe, então o erro é de conexão (e não de método): o filtro deixou passar.
    with pytest.raises(Exception) as error:  # noqa: PT011
        _w3().provider.make_request(method, [])
    assert not isinstance(error.value, RpcMethodNotAllowed)


def test_the_allowlist_has_nothing_that_acts_on_node_accounts() -> None:
    assert not {
        m for m in ALLOWED_RPC_METHODS if m.startswith(("anvil_", "evm_", "hardhat_", "debug_", "personal_", "admin_"))
    }
    assert not {"eth_accounts", "eth_sendTransaction", "eth_sign", "eth_signTransaction"} & ALLOWED_RPC_METHODS


def test_the_allowlist_is_a_subset_of_the_rpc_gateway_allowlist() -> None:
    import re
    from pathlib import Path

    gateway = (Path(__file__).resolve().parents[4] / "docker" / "rpc-gateway" / "server.js").read_text(encoding="utf-8")
    block = gateway[
        gateway.index("ALLOWED_METHODS = new Set([") : gateway.index("]);", gateway.index("ALLOWED_METHODS"))
    ]
    gateway_methods = set(re.findall(r'"([A-Za-z_]+)"', block))
    assert gateway_methods >= ALLOWED_RPC_METHODS, sorted(ALLOWED_RPC_METHODS - gateway_methods)


def test_a_dead_node_is_reported_as_unavailable_not_as_a_crash() -> None:
    from tcc_api.chain.client import ChainClient
    from tcc_api.config import Settings

    settings = Settings(
        _env_file=None,
        environment="test",
        database_url="postgresql+psycopg://app@127.0.0.1:1/x_test",  # type: ignore[arg-type]
        rpc_url=DEAD_NODE,
        energy_registry_address="0x5FbDB2315678afecb367f032d93F642f64180aa3",
    )
    chain = ChainClient(settings, load_abi(DEFAULT_ABI_PATH))
    with pytest.raises(ChainUnavailable):
        chain.owner()
    with pytest.raises(ChainUnavailable):
        chain.epoch()


def test_abi_features_and_error_selectors() -> None:
    abi = load_abi(DEFAULT_ABI_PATH)
    assert has_function(abi, "authorizedOperators")
    assert has_function(abi, "authorizeOperator")
    selectors = error_selectors(abi)
    assert selectors["0x7c214f04"] == "NotOperator"
    assert len(selectors) == len(set(selectors.values()))  # nenhum seletor repetido
    assert {"NotOwner", "NotOperator", "DeviceAlreadyRegistered", "BillAlreadyExists"} <= set(selectors.values())


def test_bytes32_matches_the_seed_and_the_dapp() -> None:
    # bytes32("DEMO-001") do Seed.s.sol e stringToHex(..., {size: 32}) do dApp e do Oracle.
    assert text_to_bytes32("DEMO-001").hex() == "44454d4f2d303031" + "00" * 24
    assert text_to_bytes32("demo-identity-001").hex() == "64656d6f2d6964656e746974792d303031" + "00" * 15
    assert text_to_bytes32("é").hex() == "c3a9" + "00" * 30  # UTF-8, não latin-1
    with pytest.raises(ValueError, match="1 a 32"):
        text_to_bytes32("x" * 33)
    with pytest.raises(ValueError, match="1 a 32"):
        text_to_bytes32("")
    with pytest.raises(ValueError, match="controle"):
        text_to_bytes32("a\x00b")
