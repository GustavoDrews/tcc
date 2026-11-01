"""Senhas: Argon2id, normalização Unicode, política e hash fictício."""

from __future__ import annotations

import unicodedata

import pytest

from tcc_api.security.senhas import HasherSenha, problemas_politica_senha

CHEAP = {"custo_tempo": 1, "memoria_kib": 8, "paralelismo": 1}


@pytest.fixture
def hasher() -> HasherSenha:
    return HasherSenha(**CHEAP)


def test_hash_e_argon2id_com_sal_aleatorio(hasher: HasherSenha) -> None:
    primeiro, segundo = hasher.hash("uma senha bem longa"), hasher.hash("uma senha bem longa")
    assert primeiro.startswith("$argon2id$")
    assert primeiro != segundo
    assert "uma senha" not in primeiro


def test_verify_so_aceita_a_senha_certa(hasher: HasherSenha) -> None:
    gravado = hasher.hash("correta-e-longa-1")
    assert hasher.verify(gravado, "correta-e-longa-1")
    assert not hasher.verify(gravado, "correta-e-longa-2")
    assert not hasher.verify(gravado, "")


def test_verify_trata_hash_lixo_como_divergente(hasher: HasherSenha) -> None:
    assert not hasher.verify("isto-nao-e-um-hash", "qualquer-coisa-longa")
    assert not hasher.verify("", "qualquer-coisa-longa")


def test_composicoes_unicode_dao_o_mesmo_hash(hasher: HasherSenha) -> None:
    composed = unicodedata.normalize("NFC", "açaí-com-acentos-1")
    decomposed = unicodedata.normalize("NFD", "açaí-com-acentos-1")
    assert composed != decomposed
    assert hasher.verify(hasher.hash(composed), decomposed)


def test_precisa_rehash_quando_o_custo_muda(hasher: HasherSenha) -> None:
    gravado = hasher.hash("senha-longa-123456")
    assert not hasher.precisa_rehash(gravado)
    stronger = HasherSenha(custo_tempo=2, memoria_kib=16, paralelismo=1)
    assert stronger.precisa_rehash(gravado)


def test_verificacao_ficticia_nunca_falha_nem_confere(hasher: HasherSenha) -> None:
    hasher.verificar_ficticio("qualquer coisa")
    hasher.verificar_ficticio("")


@pytest.mark.parametrize(
    ("senha", "usuario", "trecho"),
    [
        ("curta", "alice", "pelo menos 12"),
        ("x" * 129, "alice", "no máximo 128"),
        (" " * 12, "alice", "só espaços"),
        ("minha-ALICE-senha-1", "alice", "nome de usuário"),
    ],
)
def test_politica_recusa_senha_fraca(senha: str, usuario: str, trecho: str) -> None:
    problemas = problemas_politica_senha(senha, usuario)
    assert any(trecho in problema for problema in problemas)


def test_politica_aceita_frase_longa_sem_regra_de_composicao() -> None:
    assert problemas_politica_senha("quatro palavras simples juntas", "alice") == []
    assert problemas_politica_senha("a" * 128, "bob") == []
