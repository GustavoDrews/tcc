"""A API só fala com o nó por métodos permitidos: contas desbloqueadas e comandos de administração ficam fora."""

from __future__ import annotations

from typing import Any

import pytest
from web3 import Web3

from tcc_api.chain.abi import carregar_abi, has_funcao, seletores_erro
from tcc_api.chain.cliente import (
    METODOS_RPC_PERMITIDOS,
    ChainIndisponivel,
    MetodoRpcNaoPermitido,
    ProvedorHttpProtegido,
)
from tcc_api.chain.codificacao import texto_para_bytes32
from tcc_api.config import CAMINHO_ABI_PADRAO

DEAD_NODE = "http://127.0.0.1:1"


def _w3() -> Web3:
    return Web3(ProvedorHttpProtegido(DEAD_NODE))


@pytest.mark.parametrize(
    "chamada",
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
def test_metodos_proibidos_sao_recusados_antes_da_rede(chamada: Any) -> None:
    with pytest.raises(MetodoRpcNaoPermitido):
        chamada(_w3())


def test_requisicoes_em_lote_sao_recusadas() -> None:
    with pytest.raises(MetodoRpcNaoPermitido):
        _w3().provider.make_batch_request([("eth_chainId", [])])


@pytest.mark.parametrize("metodo", sorted(METODOS_RPC_PERMITIDOS))
def test_todo_metodo_permitido_chega_a_rede(metodo: str) -> None:
    # O nó não existe, então o erro é de conexão (e não de método): o filtro deixou passar.
    with pytest.raises(Exception) as erro:  # noqa: PT011
        _w3().provider.make_request(metodo, [])
    assert not isinstance(erro.value, MetodoRpcNaoPermitido)


def test_allowlist_nao_tem_nada_que_mexa_nas_contas_do_no() -> None:
    assert not {
        m
        for m in METODOS_RPC_PERMITIDOS
        if m.startswith(("anvil_", "evm_", "hardhat_", "debug_", "personal_", "admin_"))
    }
    assert not {"eth_accounts", "eth_sendTransaction", "eth_sign", "eth_signTransaction"} & METODOS_RPC_PERMITIDOS


def test_allowlist_e_subconjunto_da_do_rpc_gateway() -> None:
    import re
    from pathlib import Path

    caminho = Path(__file__).resolve().parents[4] / "docker" / "rpc-gateway" / "servidor.js"
    gateway = caminho.read_text(encoding="utf-8")
    bloco = gateway[
        gateway.index("METODOS_PERMITIDOS = new Set([") : gateway.index("]);", gateway.index("METODOS_PERMITIDOS"))
    ]
    metodos_gateway = set(re.findall(r'"([A-Za-z_]+)"', bloco))
    assert metodos_gateway >= METODOS_RPC_PERMITIDOS, sorted(METODOS_RPC_PERMITIDOS - metodos_gateway)


def test_no_parado_aparece_como_indisponivel_e_nao_como_falha() -> None:
    from tcc_api.chain.cliente import ClienteChain
    from tcc_api.config import Configuracao

    configuracao = Configuracao(
        _env_file=None,
        ambiente="teste",
        url_banco="postgresql+psycopg://app@127.0.0.1:1/x_test",  # type: ignore[arg-type]
        url_rpc=DEAD_NODE,
        endereco_registro_energia="0x5FbDB2315678afecb367f032d93F642f64180aa3",
    )
    chain = ClienteChain(configuracao, carregar_abi(CAMINHO_ABI_PADRAO))
    with pytest.raises(ChainIndisponivel):
        chain.owner()
    with pytest.raises(ChainIndisponivel):
        chain.epoca()


def test_recursos_da_abi_e_seletores_de_erro() -> None:
    abi = carregar_abi(CAMINHO_ABI_PADRAO)
    assert has_funcao(abi, "operadoresAutorizados")
    assert has_funcao(abi, "autorizarOperador")
    seletores = seletores_erro(abi)
    assert seletores["0x9d083136"] == "ApenasOperador"
    assert len(seletores) == len(set(seletores.values()))  # nenhum seletor repetido
    assert {"ApenasOwner", "ApenasOperador", "DispositivoJaRegistrado", "CobrancaJaExiste"} <= set(seletores.values())


def test_bytes32_igual_aos_dados_iniciais_e_ao_dapp() -> None:
    # bytes32("DEMO-001") do Seed.s.sol e stringToHex(..., {size: 32}) do dApp e do Oracle.
    assert texto_para_bytes32("DEMO-001").hex() == "44454d4f2d303031" + "00" * 24
    assert texto_para_bytes32("demo-identity-001").hex() == "64656d6f2d6964656e746974792d303031" + "00" * 15
    assert texto_para_bytes32("é").hex() == "c3a9" + "00" * 30  # UTF-8, não latin-1
    with pytest.raises(ValueError, match="1 a 32"):
        texto_para_bytes32("x" * 33)
    with pytest.raises(ValueError, match="1 a 32"):
        texto_para_bytes32("")
    with pytest.raises(ValueError, match="controle"):
        texto_para_bytes32("a\x00b")
