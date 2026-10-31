"""Chave do relayer: formatos aceitos e nada de segredo em mensagens ou representações."""

from __future__ import annotations

from pathlib import Path

import pytest

from tcc_api.chain.chaves import ErroChaveRelayer, carregar_conta_relayer
from tcc_api.chain.relayer import Relayer
from tcc_api.config import Configuracao

CHAVE = "0x" + "ab" * 32


def _configuracao(**alteracoes: object) -> Configuracao:
    base: dict[str, object] = {
        "ambiente": "teste",
        "url_banco": "postgresql+psycopg://app@127.0.0.1:1/x_test",
        "url_rpc": "http://127.0.0.1:1",
        "endereco_registro_energia": "0x5FbDB2315678afecb367f032d93F642f64180aa3",
    }
    return Configuracao(_env_file=None, **{**base, **alteracoes})  # type: ignore[arg-type]


def test_chave_de_arquivo_com_ou_sem_prefixo_e_quebra_de_linha(tmp_path: Path) -> None:
    primeiro = tmp_path / "with_prefix"
    primeiro.write_text(CHAVE + "\n")
    segundo = tmp_path / "without_prefix"
    segundo.write_text(CHAVE[2:])
    um = carregar_conta_relayer(_configuracao(chave_privada_relayer_arquivo=primeiro))
    dois = carregar_conta_relayer(_configuracao(chave_privada_relayer_arquivo=segundo))
    assert um.address == dois.address


def test_chave_da_variavel_de_desenvolvimento() -> None:
    assert carregar_conta_relayer(_configuracao(chave_privada_relayer=CHAVE)).address.startswith("0x")


@pytest.mark.parametrize("bruto", ["", "0x1234", "xyz" * 22, "0x" + "g" * 64, CHAVE + "00"])
def test_chaves_malformadas_sao_recusadas_sem_eco(tmp_path: Path, bruto: str) -> None:
    path = tmp_path / "chave"
    path.write_text(bruto)
    with pytest.raises(ErroChaveRelayer) as erro:
        carregar_conta_relayer(_configuracao(chave_privada_relayer_arquivo=path))
    assert bruto not in str(erro.value) or bruto == ""
    assert "ab" * 32 not in str(erro.value)


def test_arquivo_e_configuracao_ausentes(tmp_path: Path) -> None:
    with pytest.raises(ErroChaveRelayer, match="ler o arquivo"):
        carregar_conta_relayer(_configuracao(chave_privada_relayer_arquivo=tmp_path / "nao-existe"))
    with pytest.raises(ErroChaveRelayer, match="não está configurada"):
        carregar_conta_relayer(_configuracao())


def test_chave_nunca_aparece_nas_representacoes() -> None:
    account = carregar_conta_relayer(_configuracao(chave_privada_relayer=CHAVE))
    relayer = Relayer(account)
    assert relayer.endereco in repr(relayer)
    assert "ab" * 32 not in repr(relayer)
    assert "ab" * 32 not in str(relayer)
    configuracao = _configuracao(chave_privada_relayer=CHAVE)
    assert "ab" * 32 not in repr(configuracao)
    assert "ab" * 32 not in str(configuracao.model_dump())
