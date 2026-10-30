"""Cliente do EnergyRegistry. Toda a conversa com o nó passa por aqui, e só por métodos JSON-RPC da lista permitida.

A API assina localmente e envia `eth_sendRawTransaction`. Ela nunca usa `eth_sendTransaction`, `eth_accounts` nem
personificação: mesmo que o nó tenha contas desbloqueadas (o Anvil tem), este código não consegue usá-las.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

import requests
from eth_account.signers.local import LocalAccount
from eth_typing import HexStr
from eth_utils.address import is_same_address, to_checksum_address
from web3 import HTTPProvider, Web3
from web3.exceptions import (
    ContractCustomError,
    ContractLogicError,
    TimeExhausted,
    TransactionNotFound,
    Web3Exception,
    Web3RPCError,
)

from tcc_api.chain.abi import AbiEntries, error_selectors, has_function
from tcc_api.config import Settings

# Subconjunto do que o RPC Gateway do projeto permite (docker/rpc-gateway/server.js). Nada de contas do nó.
ALLOWED_RPC_METHODS = frozenset(
    {
        "eth_chainId",
        "net_version",
        "eth_blockNumber",
        "eth_getBalance",
        "eth_getCode",
        "eth_getTransactionCount",
        "eth_call",
        "eth_estimateGas",
        "eth_gasPrice",
        "eth_maxPriorityFeePerGas",
        "eth_feeHistory",
        "eth_getBlockByNumber",
        "eth_getBlockByHash",
        "eth_getTransactionByHash",
        "eth_getTransactionReceipt",
        "eth_getLogs",
        "eth_sendRawTransaction",
    }
)


class RpcMethodNotAllowed(RuntimeError):
    pass


class ChainUnavailable(RuntimeError):
    """O nó não respondeu (rede, timeout). Transitório: a requisição pode ser repetida."""


class InsufficientFunds(RuntimeError):
    """A conta do relayer não tem saldo para o gás. Problema de operação, não do usuário."""


class RpcRejected(RuntimeError):
    def __init__(self, code: int, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class ContractRevert(RuntimeError):
    """Reversão do contrato. `name` é o erro customizado (por exemplo `DeviceAlreadyRegistered`), se conhecido."""

    def __init__(self, name: str | None, data: str | None = None) -> None:
        super().__init__(name or "revert")
        self.name = name
        self.data = data


class GuardedHTTPProvider(HTTPProvider):
    """Toda requisição do web3 passa por `make_request`; o que não está na lista nem sai da API."""

    def make_request(self, method: Any, params: Any) -> Any:
        if method not in ALLOWED_RPC_METHODS:
            raise RpcMethodNotAllowed(f"método JSON-RPC não permitido: {method}")
        return super().make_request(method, params)

    def make_batch_request(self, requests_info: Any) -> Any:
        raise RpcMethodNotAllowed("requisições em lote (batch) não são usadas por esta API")


def _is_not_found(error: RpcRejected) -> bool:
    return "not found" in error.message.lower()


@dataclass(frozen=True)
class SignedTransaction:
    raw: bytes
    hash: str
    nonce: int
    gas: int


@contextmanager
def _translated(selectors: dict[str, str]) -> Iterator[None]:
    try:
        yield
    except ContractCustomError as error:
        data = str(error.data) if error.data else None
        raise ContractRevert(selectors.get(data[:10].lower()) if data else None, data) from error
    except ContractLogicError as error:
        raise ContractRevert(None, str(error)) from error
    except Web3RPCError as error:
        response = getattr(error, "rpc_response", None) or {}
        code = int(response.get("error", {}).get("code", 0))
        message = str(error)
        if code == -32003 or "insufficient funds" in message.lower():
            raise InsufficientFunds("saldo insuficiente para o gás") from error
        raise RpcRejected(code, message) from error
    except (requests.RequestException, OSError, TimeExhausted) as error:
        raise ChainUnavailable(type(error).__name__) from error
    except Web3Exception as error:
        raise ChainUnavailable(type(error).__name__) from error


class ChainClient:
    def __init__(self, settings: Settings, abi: AbiEntries) -> None:
        self._settings = settings
        self.w3 = Web3(GuardedHTTPProvider(settings.rpc_url, request_kwargs={"timeout": 10}))
        self.address = to_checksum_address(settings.energy_registry_address)
        self.contract = self.w3.eth.contract(address=self.address, abi=abi)
        self.abi = abi
        self._selectors = error_selectors(abi)

    # -- leituras -----------------------------------------------------------------------------------------------------
    def check_contract_version(self) -> None:
        """Contrato sem papel de operador (anterior a esta versão) não serve a esta API."""
        if not has_function(self.abi, "authorizedOperators"):
            raise RuntimeError("a ABI configurada não tem authorizedOperators")
        with _translated(self._selectors):
            if self.w3.eth.chain_id != self._settings.chain_id:
                raise RuntimeError(f"o RPC está na rede {self.w3.eth.chain_id}, esperada {self._settings.chain_id}")
            if not self.w3.eth.get_code(self.address):
                raise RuntimeError("não há contrato no endereço configurado")
        try:
            with _translated(self._selectors):
                self.contract.functions.authorizedOperators("0x" + "11" * 20).call()
        except ContractRevert as error:
            raise RuntimeError("o contrato implantado não tem o papel de operador (versão anterior)") from error

    def epoch(self) -> str:
        """Identifica ESTA cadeia (id, bloco 0 e contrato). Se o Anvil for recriado, a época muda."""
        with _translated(self._selectors):
            genesis = self.w3.eth.get_block(0)["hash"].hex()
            return f"{self.w3.eth.chain_id}:{genesis[:12]}:{self.address.lower()[:10]}"

    def owner(self) -> str:
        with _translated(self._selectors):
            return str(self.contract.functions.owner().call())

    def paused(self) -> bool:
        with _translated(self._selectors):
            return bool(self.contract.functions.paused().call())

    def tariff(self) -> int:
        with _translated(self._selectors):
            return int(self.contract.functions.tariffWeiPerWh().call())

    def is_operator(self, address: str) -> bool:
        with _translated(self._selectors):
            return bool(self.contract.functions.authorizedOperators(address).call())

    def is_owner(self, address: str) -> bool:
        return bool(is_same_address(self.owner(), address))

    def pending_nonce(self, address: str) -> int:
        with _translated(self._selectors):
            return int(self.w3.eth.get_transaction_count(to_checksum_address(address), "pending"))

    # -- escrita ------------------------------------------------------------------------------------------------------
    def simulate(self, function: str, args: list[Any], sender: str) -> None:
        """`eth_call` com o remetente real: o contrato decide antes de gastarmos gás."""
        with _translated(self._selectors):
            getattr(self.contract.functions, function)(*args).call({"from": sender})

    def sign(self, function: str, args: list[Any], account: LocalAccount, nonce: int) -> SignedTransaction:
        with _translated(self._selectors):
            transaction = getattr(self.contract.functions, function)(*args).build_transaction(
                {"from": account.address, "nonce": nonce, "chainId": self._settings.chain_id}
            )
            signed = account.sign_transaction(transaction)
        return SignedTransaction(
            raw=bytes(signed.raw_transaction),
            hash="0x" + signed.hash.hex().removeprefix("0x"),
            nonce=nonce,
            gas=int(transaction["gas"]),
        )

    def send_raw(self, raw: bytes) -> str:
        with _translated(self._selectors):
            return "0x" + self.w3.eth.send_raw_transaction(raw).hex().removeprefix("0x")

    # -- acompanhamento -----------------------------------------------------------------------------------------------
    def receipt(self, tx_hash: str) -> Any | None:
        try:
            with _translated(self._selectors):
                return self.w3.eth.get_transaction_receipt(HexStr(tx_hash))
        except TransactionNotFound:
            return None
        except RpcRejected as error:
            if _is_not_found(error):  # o Anvil responde "not found" como erro de RPC para transação ainda não minerada
                return None
            raise

    def transaction(self, tx_hash: str) -> Any | None:
        try:
            with _translated(self._selectors):
                return self.w3.eth.get_transaction(HexStr(tx_hash))
        except TransactionNotFound:
            return None
        except RpcRejected as error:
            if _is_not_found(error):
                return None
            raise

    def wait_receipt(self, tx_hash: str, *, timeout: float, poll: float) -> Any | None:
        """Receipt, ou `None` se não apareceu no prazo (resultado ainda desconhecido, não falha)."""
        try:
            return self.w3.eth.wait_for_transaction_receipt(HexStr(tx_hash), timeout=timeout, poll_latency=poll)
        except TimeExhausted:
            return None
        except TransactionNotFound:
            return None
        except (requests.RequestException, OSError) as error:
            raise ChainUnavailable(type(error).__name__) from error

    def events(self, receipt: Any, name: str) -> list[dict[str, Any]]:
        """Eventos do contrato com este nome no receipt, com os argumentos decodificados."""
        decoded = getattr(self.contract.events, name)().process_receipt(receipt)
        return [dict(item["args"]) for item in decoded]
