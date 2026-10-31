"""Prontidão e subida segura: contrato certo, relayer autorizado e nunca igual ao owner."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from tcc_api.config import CAMINHO_ABI_PADRAO, Configuracao
from tcc_api.main import criar_app
from tests.integration import ambiente_chain as modulo_chain
from tests.integration.ambiente_chain import AmbienteChain
from tests.integration.conftest import Banco


def _configuracao(banco: Banco, env: AmbienteChain, **alteracoes: object) -> Configuracao:
    base: dict[str, object] = {
        "ambiente": "teste",
        "url_banco": banco.url_app,
        "url_rpc": env.url,
        "endereco_registro_energia": env.endereco,
        "chave_privada_relayer": env.relayer.key.hex(),
        "argon2_custo_tempo": 1,
        "argon2_memoria_kib": 8,
        "argon2_paralelismo": 1,
    }
    return Configuracao(**{**base, **alteracoes})  # type: ignore[arg-type]


def _readyz(configuracao: Configuracao) -> tuple[int, dict[str, object]]:
    with TestClient(criar_app(configuracao)) as navegador_teste:
        resposta = navegador_teste.get("/readyz")
    return resposta.status_code, resposta.json()


def test_tudo_pronto(banco: Banco, ambiente_chain: AmbienteChain) -> None:
    status, corpo = _readyz(_configuracao(banco, ambiente_chain))
    assert status == 200
    assert corpo["verificacoes"] == {
        "banco": "ok",
        "migracoes": "ok",
        "papel_banco": "ok",
        "rpc": "ok",
        "contrato": "ok",
        "relayer": "ok",
    }


def test_relayer_nao_autorizado_pelo_owner_nao_esta_pronto(banco: Banco, ambiente_chain: AmbienteChain) -> None:
    ambiente_chain.transacao_owner(ambiente_chain.contract.functions.revogarOperador(ambiente_chain.relayer.address))
    status, corpo = _readyz(_configuracao(banco, ambiente_chain))
    assert (status, corpo["verificacoes"]["relayer"]) == (503, "nao_autorizado")  # type: ignore[index]


def test_no_inacessivel_aparece_sem_vazar_detalhes(banco: Banco, ambiente_chain: AmbienteChain) -> None:
    status, corpo = _readyz(_configuracao(banco, ambiente_chain, url_rpc="http://127.0.0.1:1"))
    assert status == 503
    assert corpo["verificacoes"] == {  # type: ignore[comparison-overlap]
        "banco": "ok",
        "migracoes": "ok",
        "papel_banco": "ok",
        "rpc": "indisponivel",
        "contrato": "desconhecido",
        "relayer": "desconhecido",
    }
    assert "127.0.0.1" not in json.dumps(corpo)


def test_contrato_sem_papel_de_operador_e_invalido(banco: Banco, ambiente_chain: AmbienteChain, tmp_path: Path) -> None:
    abi_antiga = [
        entry for entry in json.loads(CAMINHO_ABI_PADRAO.read_text()) if "perador" not in entry.get("name", "")
    ]
    path = tmp_path / "abi-antiga.json"
    path.write_text(json.dumps(abi_antiga))
    status, corpo = _readyz(_configuracao(banco, ambiente_chain, caminho_abi=path))
    assert (status, corpo["verificacoes"]["contrato"]) == (503, "invalido")  # type: ignore[index]


def test_sem_contrato_no_endereco_ou_rede_errada_e_invalido(banco: Banco, ambiente_chain: AmbienteChain) -> None:
    lugar_nenhum = _readyz(_configuracao(banco, ambiente_chain, endereco_registro_energia="0x" + "12" * 20))
    rede_errada = _readyz(_configuracao(banco, ambiente_chain, chain_id=1))
    assert lugar_nenhum[1]["verificacoes"]["contrato"] == "invalido"  # type: ignore[index]
    assert rede_errada[1]["verificacoes"]["contrato"] == "invalido"  # type: ignore[index]


def test_sem_chave_do_relayer_a_api_roda_mas_nao_fica_pronta(banco: Banco, ambiente_chain: AmbienteChain) -> None:
    status, corpo = _readyz(_configuracao(banco, ambiente_chain, chave_privada_relayer=None))
    assert (status, corpo["verificacoes"]["relayer"]) == (503, "nao_configurado")  # type: ignore[index]


def test_api_nao_sobe_se_o_relayer_for_o_owner(banco: Banco, url_anvil: str) -> None:
    same = modulo_chain.deploy(url_anvil, relayer_is_owner=True)
    with pytest.raises(RuntimeError, match="relayer é a do owner"), TestClient(criar_app(_configuracao(banco, same))):
        pass


def test_api_sobe_com_o_no_fora_e_avisa_depois(banco: Banco, ambiente_chain: AmbienteChain) -> None:
    configuracao = _configuracao(banco, ambiente_chain, url_rpc="http://127.0.0.1:1")
    with TestClient(criar_app(configuracao)) as navegador_teste:  # a conferência do owner fica para o /readyz
        assert navegador_teste.get("/healthz").status_code == 200
