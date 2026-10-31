"""Vida e prontidão da API contra um PostgreSQL real."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from tcc_api.config import Configuracao
from tcc_api.main import criar_app
from tests.integration.conftest import ENDERECO_REGISTRO, Banco


def test_healthz_sempre_ok(navegador_teste: TestClient) -> None:
    resposta = navegador_teste.get("/healthz")
    assert resposta.status_code == 200
    assert resposta.json() == {"estado": "ok"}


def test_readyz_fica_pronto_com_banco_e_chain_ok(cliente_chain: TestClient) -> None:
    resposta = cliente_chain.get("/readyz")
    assert resposta.status_code == 200
    assert resposta.json() == {
        "estado": "pronta",
        "verificacoes": {
            "banco": "ok",
            "migracoes": "ok",
            "papel_banco": "ok",
            "rpc": "ok",
            "contrato": "ok",
            "relayer": "ok",
        },
    }


def test_readyz_nao_fica_pronto_com_o_no_inacessivel(navegador_teste: TestClient) -> None:
    resposta = navegador_teste.get("/readyz")  # o `navegador_teste` comum aponta para um nó que não existe
    assert resposta.status_code == 503
    verificacoes = resposta.json()["verificacoes"]
    assert (verificacoes["banco"], verificacoes["migracoes"], verificacoes["rpc"]) == ("ok", "ok", "indisponivel")


def test_readyz_acusa_migracao_desatualizada(navegador_teste: TestClient, banco: Banco) -> None:
    engine = create_engine(banco.url_admin)
    with engine.begin() as conexao:
        conexao.execute(text("UPDATE alembic_version SET version_num = '0000'"))
    engine.dispose()
    resposta = navegador_teste.get("/readyz")
    assert resposta.status_code == 503
    assert resposta.json()["verificacoes"]["migracoes"] == "desatualizada"


def test_readyz_nao_vaza_detalhes_com_o_banco_fora(banco: Banco) -> None:
    broken = banco.url_app.replace("127.0.0.1:", "127.0.0.1:1")  # porta inexistente
    configuracao = Configuracao(
        ambiente="teste",
        url_banco=broken,  # type: ignore[arg-type]
        url_rpc="http://127.0.0.1:1",
        endereco_registro_energia=ENDERECO_REGISTRO,
    )
    with TestClient(criar_app(configuracao)) as navegador_teste:
        resposta = navegador_teste.get("/readyz")
    assert resposta.status_code == 503
    corpo = resposta.json()
    assert corpo["estado"] == "indisponivel"
    assert {chave: corpo["verificacoes"][chave] for chave in ("banco", "migracoes", "papel_banco")} == {
        "banco": "indisponivel",
        "migracoes": "desconhecido",
        "papel_banco": "desconhecido",
    }
    assert "127.0.0.1" not in resposta.text  # nenhum host, porta ou texto de exceção na resposta


def test_readyz_recusa_superusuario_em_producao(banco: Banco, tmp_path: Path) -> None:
    key_file = tmp_path / "relayer_key"
    key_file.write_text("0x" + "ab" * 32)
    configuracao = Configuracao(
        ambiente="producao",
        url_banco=banco.url_admin,  # type: ignore[arg-type]  # superusuário de propósito
        url_rpc="http://127.0.0.1:1",
        endereco_registro_energia=ENDERECO_REGISTRO,
        chave_privada_relayer_arquivo=key_file,
        origens_permitidas="https://distribuidora.exemplo.test",
    )
    with TestClient(criar_app(configuracao)) as navegador_teste:
        resposta = navegador_teste.get("/readyz")
    assert resposta.status_code == 503
    assert resposta.json()["verificacoes"]["papel_banco"] == "superusuario"


def test_rota_desconhecida_usa_o_formato_de_erro(navegador_teste: TestClient) -> None:
    resposta = navegador_teste.get("/nao-existe", headers={"x-request-id": "abcdefgh-1234"})
    assert resposta.status_code == 404
    corpo = resposta.json()["erro"]
    assert corpo["codigo"] == "nao_encontrado"
    assert corpo["idRequisicao"] == "abcdefgh-1234"
    assert resposta.headers["x-request-id"] == "abcdefgh-1234"
    assert resposta.headers["x-content-type-options"] == "nosniff"
