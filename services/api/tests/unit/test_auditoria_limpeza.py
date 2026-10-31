"""Auditoria: só chaves permitidas e valores simples chegam ao banco."""

from __future__ import annotations

import uuid

from tcc_api.auditoria import CHAVES_DETALHES_PERMITIDAS, hash_usuario, limpar_detalhes


def test_chaves_com_cara_de_segredo_sao_descartadas() -> None:
    limpos = limpar_detalhes(
        {
            "senha": "hunter2",
            "token": "abc",
            "cookie": "x",
            "private_key": "0xaa",
            "authorization": "Bearer x",
            "motivo": "ok",
        }
    )
    assert limpos == {"motivo": "ok"}


def test_so_valores_simples_ficam() -> None:
    limpos = limpar_detalhes(
        {
            "motivo": "x" * 500,
            "sessoes_revogadas": 3,
            "id_medidor": None,
            "caminho": ["a", "b"],
            "metodo": {"nested": "dict"},
        }
    )
    assert limpos["motivo"] == "x" * 200
    assert limpos["sessoes_revogadas"] == 3
    assert limpos["id_medidor"] is None
    assert "caminho" not in limpos
    assert "metodo" not in limpos


def test_uuid_vira_texto() -> None:
    value = uuid.uuid4()
    assert limpar_detalhes({"id_sessao": value}) == {"id_sessao": str(value)}


def test_entrada_vazia() -> None:
    assert limpar_detalhes(None) == {}
    assert limpar_detalhes({}) == {}


def test_chaves_permitidas_nao_parecem_segredo() -> None:
    forbidden = ("senha", "senha", "token", "secret", "cookie", "csrf", "chave", "authorization")
    assert not [chave for chave in CHAVES_DETALHES_PERMITIDAS if any(word in chave for word in forbidden)]


def test_hash_do_usuario_e_curto_estavel_e_nao_e_o_nome() -> None:
    assert hash_usuario("alice") == hash_usuario("alice")
    assert hash_usuario("alice") != hash_usuario("bob")
    assert "alice" not in hash_usuario("alice")
    assert len(hash_usuario("alice")) == 16
