"""Cadeia de teste: um EnergyRegistry novo num Anvil efêmero, com um relayer financiado e autorizado.

Este código é do TESTE (usa as contas desbloqueadas do Anvil para preparar o cenário). A API, não: ela só envia
transações assinadas por ela mesma.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from eth_account import Account
from eth_account.signers.local import LocalAccount
from web3 import HTTPProvider, Web3

from tests.support import REPO_ROOT

ARTIFACT = REPO_ROOT / "contracts" / "out" / "RegistroEnergia.sol" / "RegistroEnergia.json"
TARIFF = 10**12
DAY = 24 * 3600


@dataclass
class ChainEnv:
    w3: Web3
    url: str
    contract: Any
    owner: str
    oracle: str
    stranger: str
    customers: list[str]
    relayer: LocalAccount

    @property
    def address(self) -> str:
        return str(self.contract.address)

    # -- ações do owner (no produto, assinadas no navegador) ----------------------------------------------------------
    def owner_tx(self, function: Any) -> Any:
        """Envia uma transação do owner e espera o receipt."""
        return self.w3.eth.wait_for_transaction_receipt(function.transact({"from": self.owner}))

    # -- relógio e mineração ------------------------------------------------------------------------------------------
    def rpc(self, method: str, *params: Any) -> Any:
        return self.w3.provider.make_request(method, list(params))

    def mine(self) -> None:
        self.rpc("evm_mine")

    def set_automine(self, enabled: bool) -> None:
        self.rpc("evm_setAutomine", enabled)

    def increase_time(self, seconds: int) -> None:
        self.rpc("evm_increaseTime", seconds)
        self.mine()

    def now(self) -> int:
        return int(self.w3.eth.get_block("latest")["timestamp"])

    # -- dados da medição (o Oracle faz isso em produção) -------------------------------------------------------------
    def record_reading(self, meter_id: int, energy_wh: int, *, tamper: bool = False) -> None:
        sequence = int(self.contract.functions.getReadingCount(meter_id).call()) + 1
        timestamp = self.now() + sequence
        data_hash = self.contract.functions.computeDataHash(
            meter_id, timestamp, 220000, 1000, 220000000, energy_wh, 1000, sequence, tamper
        ).call()
        function = self.contract.functions.recordReading(
            meter_id, timestamp, 220000, 1000, 220000000, energy_wh, 1000, sequence, tamper, data_hash
        )
        self.w3.eth.wait_for_transaction_receipt(function.transact({"from": self.oracle}))


def deploy(url: str, *, relayer_is_owner: bool = False) -> ChainEnv:
    w3 = Web3(HTTPProvider(url))
    accounts = w3.eth.accounts
    relayer = Account.create()
    w3.eth.wait_for_transaction_receipt(
        w3.eth.send_transaction({"from": accounts[0], "to": relayer.address, "value": 10**19})
    )

    artifact = json.loads(ARTIFACT.read_text(encoding="utf-8"))
    factory = w3.eth.contract(abi=artifact["abi"], bytecode=artifact["bytecode"]["object"])
    if relayer_is_owner:
        # O mesmo endereço implanta e opera: serve para provar que a API recusa um relayer igual ao owner.
        deployment = factory.constructor().build_transaction(
            {
                "from": relayer.address,
                "nonce": w3.eth.get_transaction_count(relayer.address),
                "chainId": w3.eth.chain_id,
            }
        )
        receipt = w3.eth.wait_for_transaction_receipt(
            w3.eth.send_raw_transaction(relayer.sign_transaction(deployment).raw_transaction)
        )
    else:
        receipt = w3.eth.wait_for_transaction_receipt(factory.constructor().transact({"from": accounts[0]}))
    contract = w3.eth.contract(address=receipt["contractAddress"], abi=artifact["abi"])

    env = ChainEnv(
        w3=w3,
        url=url,
        contract=contract,
        owner=relayer.address if relayer_is_owner else accounts[0],
        oracle=accounts[1],
        stranger=accounts[2],
        customers=[accounts[3], accounts[4], accounts[5]],
        relayer=relayer,
    )
    if not relayer_is_owner:
        env.owner_tx(contract.functions.authorizeOperator(relayer.address))
        env.owner_tx(contract.functions.authorizeOracle(accounts[1]))
        env.owner_tx(contract.functions.setTariff(TARIFF))
    return env
