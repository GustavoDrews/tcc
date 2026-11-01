"""Cadeia de teste: um RegistroEnergia novo num Anvil efêmero, com um relayer financiado e autorizado.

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

from tests.suporte import RAIZ_REPO

ARTIFACT = RAIZ_REPO / "contracts" / "out" / "RegistroEnergia.sol" / "RegistroEnergia.json"
TARIFA = 10**12
DIA = 24 * 3600


@dataclass
class AmbienteChain:
    w3: Web3
    url: str
    contract: Any
    owner: str
    oracle: str
    estranho: str
    clientes: list[str]
    relayer: LocalAccount

    @property
    def endereco(self) -> str:
        return str(self.contract.address)

    # -- ações do owner (no produto, assinadas no navegador) ----------------------------------------------------------
    def transacao_owner(self, funcao: Any) -> Any:
        """Envia uma transação do owner e espera o recibo."""
        return self.w3.eth.wait_for_transaction_receipt(funcao.transact({"from": self.owner}))

    # -- relógio e mineração ------------------------------------------------------------------------------------------
    def rpc(self, method: str, *parametros: Any) -> Any:
        return self.w3.provider.make_request(method, list(parametros))

    def minerar(self) -> None:
        self.rpc("evm_mine")

    def set_automine(self, enabled: bool) -> None:
        self.rpc("evm_setAutomine", enabled)

    def increase_time(self, seconds: int) -> None:
        self.rpc("evm_increaseTime", seconds)
        self.minerar()

    def agora(self) -> int:
        return int(self.w3.eth.get_block("latest")["timestamp"])

    # -- dados da medição (o Oracle faz isso em produção) -------------------------------------------------------------
    def registrar_leitura(self, id_medidor: int, energia_wh: int, *, violacao: bool = False) -> None:
        sequencia = int(self.contract.functions.getQuantidadeLeituras(id_medidor).call()) + 1
        timestamp = self.agora() + sequencia
        hash_dados = self.contract.functions.calcularHashDados(
            id_medidor, timestamp, 220000, 1000, 220000000, energia_wh, 1000, sequencia, violacao
        ).call()
        funcao = self.contract.functions.registrarLeitura(
            id_medidor, timestamp, 220000, 1000, 220000000, energia_wh, 1000, sequencia, violacao, hash_dados
        )
        self.w3.eth.wait_for_transaction_receipt(funcao.transact({"from": self.oracle}))


def deploy(url: str, *, relayer_is_owner: bool = False) -> AmbienteChain:
    w3 = Web3(HTTPProvider(url))
    contas = w3.eth.accounts
    relayer = Account.create()
    w3.eth.wait_for_transaction_receipt(
        w3.eth.send_transaction({"from": contas[0], "to": relayer.address, "value": 10**19})
    )

    artefato = json.loads(ARTIFACT.read_text(encoding="utf-8"))
    factory = w3.eth.contract(abi=artefato["abi"], bytecode=artefato["bytecode"]["object"])
    if relayer_is_owner:
        # O mesmo endereço implanta e opera: serve para provar que a API recusa um relayer igual ao owner.
        implantacao = factory.constructor().build_transaction(
            {
                "from": relayer.address,
                "nonce": w3.eth.get_transaction_count(relayer.address),
                "chainId": w3.eth.chain_id,
            }
        )
        recibo = w3.eth.wait_for_transaction_receipt(
            w3.eth.send_raw_transaction(relayer.sign_transaction(implantacao).raw_transaction)
        )
    else:
        recibo = w3.eth.wait_for_transaction_receipt(factory.constructor().transact({"from": contas[0]}))
    contract = w3.eth.contract(address=recibo["contractAddress"], abi=artefato["abi"])

    env = AmbienteChain(
        w3=w3,
        url=url,
        contract=contract,
        owner=relayer.address if relayer_is_owner else contas[0],
        oracle=contas[1],
        estranho=contas[2],
        clientes=[contas[3], contas[4], contas[5]],
        relayer=relayer,
    )
    if not relayer_is_owner:
        env.transacao_owner(contract.functions.autorizarOperador(relayer.address))
        env.transacao_owner(contract.functions.autorizarOracle(contas[1]))
        env.transacao_owner(contract.functions.setTarifa(TARIFA))
    return env
