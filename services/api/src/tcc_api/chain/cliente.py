"""Cliente do RegistroEnergia. Toda a conversa com o nó passa por aqui, e só por métodos JSON-RPC da lista permitida.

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

from tcc_api.chain.abi import EntradasAbi, has_funcao, seletores_erro
from tcc_api.config import Configuracao

# Subconjunto do que o RPC Gateway do projeto permite (docker/rpc-gateway/server.js). Nada de contas do nó.
METODOS_RPC_PERMITIDOS = frozenset(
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


class MetodoRpcNaoPermitido(RuntimeError):
    pass


class ChainIndisponivel(RuntimeError):
    """O nó não respondeu (rede, timeout). Transitório: a requisição pode ser repetida."""


class SaldoInsuficiente(RuntimeError):
    """A conta do relayer não tem saldo para o gás. Problema de operação, não do usuário."""


class RpcRecusou(RuntimeError):
    def __init__(self, code: int, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class ContratoReverteu(RuntimeError):
    """Reversão do contrato. `name` é o erro customizado (por exemplo `DispositivoJaRegistrado`), se conhecido."""

    def __init__(self, name: str | None, data: str | None = None) -> None:
        super().__init__(name or "revert")
        self.name = name
        self.data = data


class ProvedorHttpProtegido(HTTPProvider):
    """Toda requisição do web3 passa por `make_request`; o que não está na lista nem sai da API."""

    def make_request(self, method: Any, parametros: Any) -> Any:
        if method not in METODOS_RPC_PERMITIDOS:
            raise MetodoRpcNaoPermitido(f"método JSON-RPC não permitido: {method}")
        return super().make_request(method, parametros)

    def make_batch_request(self, requests_info: Any) -> Any:
        raise MetodoRpcNaoPermitido("requisições em lote (batch) não são usadas por esta API")


def _is_nao_encontrado(erro: RpcRecusou) -> bool:
    return "not found" in erro.message.lower()


@dataclass(frozen=True)
class TransacaoAssinada:
    bruto: bytes
    hash: str
    nonce: int
    gas: int


@contextmanager
def _traduzido(seletores: dict[str, str]) -> Iterator[None]:
    try:
        yield
    except ContractCustomError as erro:
        data = str(erro.data) if erro.data else None
        raise ContratoReverteu(seletores.get(data[:10].lower()) if data else None, data) from erro
    except ContractLogicError as erro:
        raise ContratoReverteu(None, str(erro)) from erro
    except Web3RPCError as erro:
        resposta = getattr(erro, "rpc_response", None) or {}
        code = int(resposta.get("error", {}).get("code", 0))
        message = str(erro)
        if code == -32003 or "insufficient funds" in message.lower():
            raise SaldoInsuficiente("saldo insuficiente para o gás") from erro
        raise RpcRecusou(code, message) from erro
    except (requests.RequestException, OSError, TimeExhausted) as erro:
        raise ChainIndisponivel(type(erro).__name__) from erro
    except Web3Exception as erro:
        raise ChainIndisponivel(type(erro).__name__) from erro


class ClienteChain:
    def __init__(self, configuracao: Configuracao, abi: EntradasAbi) -> None:
        self._settings = configuracao
        self.w3 = Web3(ProvedorHttpProtegido(configuracao.url_rpc, request_kwargs={"timeout": 10}))
        self.endereco = to_checksum_address(configuracao.endereco_registro_energia)
        self.contract = self.w3.eth.contract(address=self.endereco, abi=abi)
        self.abi = abi
        self._selectors = seletores_erro(abi)

    # -- leituras -----------------------------------------------------------------------------------------------------
    def conferir_versao_contrato(self) -> None:
        """Contrato sem papel de operador (anterior a esta versão) não serve a esta API."""
        if not has_funcao(self.abi, "operadoresAutorizados"):
            raise RuntimeError("a ABI configurada não tem operadoresAutorizados")
        with _traduzido(self._selectors):
            if self.w3.eth.chain_id != self._settings.chain_id:
                raise RuntimeError(f"o RPC está na rede {self.w3.eth.chain_id}, esperada {self._settings.chain_id}")
            if not self.w3.eth.get_code(self.endereco):
                raise RuntimeError("não há contrato no endereço configurado")
        try:
            with _traduzido(self._selectors):
                self.contract.functions.operadoresAutorizados("0x" + "11" * 20).call()
        except ContratoReverteu as erro:
            raise RuntimeError("o contrato implantado não tem o papel de operador (versão anterior)") from erro

    def epoca(self) -> str:
        """Identifica ESTA cadeia (id, bloco 0 e contrato). Se o Anvil for recriado, a época muda."""
        with _traduzido(self._selectors):
            genese = self.w3.eth.get_block(0)["hash"].hex()
            return f"{self.w3.eth.chain_id}:{genese[:12]}:{self.endereco.lower()[:10]}"

    def owner(self) -> str:
        with _traduzido(self._selectors):
            return str(self.contract.functions.owner().call())

    def pausado(self) -> bool:
        with _traduzido(self._selectors):
            return bool(self.contract.functions.pausado().call())

    def tarifa(self) -> int:
        with _traduzido(self._selectors):
            return int(self.contract.functions.tarifaWeiPorWh().call())

    def is_operador(self, endereco: str) -> bool:
        with _traduzido(self._selectors):
            return bool(self.contract.functions.operadoresAutorizados(endereco).call())

    def is_owner(self, endereco: str) -> bool:
        return bool(is_same_address(self.owner(), endereco))

    def nonce_pendente(self, endereco: str) -> int:
        with _traduzido(self._selectors):
            return int(self.w3.eth.get_transaction_count(to_checksum_address(endereco), "pending"))

    # -- escrita ------------------------------------------------------------------------------------------------------
    def simular(self, funcao: str, argumentos: list[Any], remetente: str) -> None:
        """`eth_call` com o remetente real: o contrato decide antes de gastarmos gás."""
        with _traduzido(self._selectors):
            getattr(self.contract.functions, funcao)(*argumentos).call({"from": remetente})

    def sign(self, funcao: str, argumentos: list[Any], account: LocalAccount, nonce: int) -> TransacaoAssinada:
        with _traduzido(self._selectors):
            transacao = getattr(self.contract.functions, funcao)(*argumentos).build_transaction(
                {"from": account.address, "nonce": nonce, "chainId": self._settings.chain_id}
            )
            assinada = account.sign_transaction(transacao)
        return TransacaoAssinada(
            bruto=bytes(assinada.raw_transaction),
            hash="0x" + assinada.hash.hex().removeprefix("0x"),
            nonce=nonce,
            gas=int(transacao["gas"]),
        )

    def enviar_bruta(self, bruto: bytes) -> str:
        with _traduzido(self._selectors):
            return "0x" + self.w3.eth.send_raw_transaction(bruto).hex().removeprefix("0x")

    # -- acompanhamento -----------------------------------------------------------------------------------------------
    def recibo(self, hash_transacao: str) -> Any | None:
        try:
            with _traduzido(self._selectors):
                return self.w3.eth.get_transaction_receipt(HexStr(hash_transacao))
        except TransactionNotFound:
            return None
        except RpcRecusou as erro:
            if _is_nao_encontrado(
                erro
            ):  # o Anvil responde "not found" como erro de RPC para transação ainda não minerada
                return None
            raise

    def transacao(self, hash_transacao: str) -> Any | None:
        try:
            with _traduzido(self._selectors):
                return self.w3.eth.get_transaction(HexStr(hash_transacao))
        except TransactionNotFound:
            return None
        except RpcRecusou as erro:
            if _is_nao_encontrado(erro):
                return None
            raise

    def esperar_recibo(self, hash_transacao: str, *, timeout: float, intervalo: float) -> Any | None:
        """Receipt, ou `None` se não apareceu no prazo (resultado ainda desconhecido, não falha)."""
        try:
            return self.w3.eth.wait_for_transaction_receipt(
                HexStr(hash_transacao), timeout=timeout, poll_latency=intervalo
            )
        except TimeExhausted:
            return None
        except TransactionNotFound:
            return None
        except (requests.RequestException, OSError) as erro:
            raise ChainIndisponivel(type(erro).__name__) from erro

    def eventos(self, recibo: Any, name: str) -> list[dict[str, Any]]:
        """Eventos do contrato com este nome no recibo, com os argumentos decodificados."""
        decodificados = getattr(self.contract.events, name)().process_receipt(recibo)
        return [dict(item["args"]) for item in decodificados]
