"""Configuração fail-fast: o perfil de produção recusa combinações inseguras."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from tcc_api.config import Configuracao, caminho_abi_padrao

REGISTRO = "0x5FbDB2315678afecb367f032d93F642f64180aa3"
BASE: dict[str, Any] = {
    "url_banco": "postgresql+psycopg://app:segredo-do-banco@db:5432/tcc",
    "url_rpc": "http://rpc-gateway:8080",
    "endereco_registro_energia": REGISTRO,
}
PRODUCTION: dict[str, Any] = {
    **BASE,
    "ambiente": "producao",
    "chave_privada_relayer_arquivo": "/run/secrets/relayer_key",
    "origens_permitidas": "https://distribuidora.exemplo.test",
}


def _build(**alteracoes: Any) -> Configuracao:
    return Configuracao(_env_file=None, **{**PRODUCTION, **alteracoes})


def test_configuracao_de_producao_valida() -> None:
    configuracao = _build()
    assert configuracao.is_producao
    assert configuracao.cookie_seguro is True
    assert configuracao.docs_habilitada is False
    assert configuracao.origens == frozenset({"https://distribuidora.exemplo.test"})


def test_ambiente_padrao_e_producao() -> None:
    with pytest.raises(ValidationError, match="API_CHAVE_PRIVADA_RELAYER_ARQUIVO"):
        Configuracao(_env_file=None, **BASE)


def test_segredos_nao_aparecem_no_repr() -> None:
    configuracao = _build()
    assert "segredo-do-banco" not in repr(configuracao)
    assert "segredo-do-banco" not in str(configuracao.model_dump())


@pytest.mark.parametrize(
    ("alteracoes", "message"),
    [
        ({"cookie_seguro": False}, "API_COOKIE_SEGURO"),
        (
            {"chave_privada_relayer_arquivo": None, "chave_privada_relayer": "0x" + "11" * 32},
            "só de API_CHAVE_PRIVADA_RELAYER_ARQUIVO",
        ),
        ({"origens_permitidas": ""}, "API_ORIGENS_PERMITIDAS é obrigatório"),
        ({"origens_permitidas": "http://distribuidora.exemplo.test"}, "https://"),
        ({"docs_habilitada": True}, "API_DOCS_HABILITADA"),
    ],
)
def test_producao_recusa_combinacoes_inseguras(alteracoes: dict[str, Any], message: str) -> None:
    with pytest.raises(ValidationError, match=message):
        _build(**alteracoes)


def test_duas_fontes_de_chave_do_relayer_sao_ambiguas() -> None:
    with pytest.raises(ValidationError, match="OU por variável"):
        _build(ambiente="desenvolvimento", chave_privada_relayer="0x" + "11" * 32)


def test_desenvolvimento_pode_usar_a_variavel_da_chave_e_http() -> None:
    configuracao = Configuracao(
        _env_file=None,
        **BASE,
        ambiente="desenvolvimento",
        chave_privada_relayer="0x" + "11" * 32,
        cookie_seguro=False,
        origens_permitidas="http://127.0.0.1:5174",
        docs_habilitada=True,
    )
    assert not configuracao.is_producao
    assert configuracao.origens == frozenset({"http://127.0.0.1:5174"})


def test_ambiente_de_teste_nao_exige_relayer() -> None:
    assert Configuracao(_env_file=None, **BASE, ambiente="teste").ambiente == "teste"


def test_desenvolvimento_ainda_exige_relayer() -> None:
    with pytest.raises(ValidationError, match="API_CHAVE_PRIVADA_RELAYER_ARQUIVO"):
        Configuracao(_env_file=None, **BASE, ambiente="desenvolvimento")


@pytest.mark.parametrize(
    "origem",
    ["https://exemplo.test/caminho", "ftp://exemplo.test", "exemplo.test", "https://"],
)
def test_origens_precisam_ser_exatas(origem: str) -> None:
    with pytest.raises(ValidationError, match="origem inválida"):
        _build(origens_permitidas=origem)


def test_origens_sao_normalizadas_sem_barra_final() -> None:
    configuracao = _build(origens_permitidas="https://a.exemplo.test, https://b.exemplo.test")
    assert configuracao.origens == frozenset({"https://a.exemplo.test", "https://b.exemplo.test"})


@pytest.mark.parametrize("endereco", ["0x" + "0" * 40, "nao-e-endereco", "0x123"])
def test_endereco_do_registro_precisa_ser_valido(endereco: str) -> None:
    with pytest.raises(ValidationError, match="endereço EVM"):
        _build(endereco_registro_energia=endereco)


def test_endereco_do_registro_vai_em_checksum() -> None:
    assert _build(endereco_registro_energia=REGISTRO.lower()).endereco_registro_energia == REGISTRO


def test_url_do_banco_usa_o_driver_psycopg() -> None:
    with pytest.raises(ValidationError, match="postgresql\\+psycopg"):
        _build(url_banco="postgresql://app@db/tcc")


def test_valores_vem_do_ambiente(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("API_AMBIENTE", "teste")
    monkeypatch.setenv("API_URL_BANCO", BASE["url_banco"])
    monkeypatch.setenv("API_URL_RPC", BASE["url_rpc"])
    monkeypatch.setenv("API_ENDERECO_REGISTRO_ENERGIA", REGISTRO)
    monkeypatch.setenv("API_SESSAO_INATIVIDADE_MINUTOS", "10")
    configuracao = Configuracao()  # type: ignore[chamada-arg]
    assert configuracao.ambiente == "teste"
    assert configuracao.sessao_inatividade_minutos == 10


def test_caminho_padrao_da_abi_aponta_para_a_do_repositorio() -> None:
    path = caminho_abi_padrao(Path("/repo/services/api/src/tcc_api/config.py"))
    assert path == Path("/repo/packages/abi/RegistroEnergia.json")


def test_caminho_padrao_da_abi_nao_falha_na_imagem() -> None:
    # Na imagem o módulo fica em /app/src/tcc_api: não há raiz de repositório e o import não pode quebrar.
    assert caminho_abi_padrao(Path("/app/src/tcc_api/config.py")).name == "RegistroEnergia.json"
