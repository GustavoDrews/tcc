"""Token de sessão, hash armazenado e token CSRF derivado."""

from __future__ import annotations

from tcc_api.security.sessoes import csrf_confere, hash_token, novo_token_sessao, token_csrf_de


def test_tokens_tem_256_bits_e_nao_repetem() -> None:
    tokens = {novo_token_sessao() for _ in range(200)}
    assert len(tokens) == 200
    assert all(len(token) >= 43 for token in tokens)  # 32 bytes em base64url


def test_hash_gravado_e_sha256_e_nao_o_token() -> None:
    token = novo_token_sessao()
    digest = hash_token(token)
    assert len(digest) == 32
    assert token.encode() not in digest
    assert hash_token(token) == digest


def test_token_csrf_e_estavel_por_sessao_e_muda_entre_sessoes() -> None:
    primeiro, segundo = novo_token_sessao(), novo_token_sessao()
    assert token_csrf_de(primeiro) == token_csrf_de(primeiro)
    assert token_csrf_de(primeiro) != token_csrf_de(segundo)
    assert token_csrf_de(primeiro) != primeiro


def test_conferencia_do_csrf() -> None:
    token = novo_token_sessao()
    assert csrf_confere(token, token_csrf_de(token))
    assert not csrf_confere(token, token_csrf_de(novo_token_sessao()))
    assert not csrf_confere(token, None)
    assert not csrf_confere(token, "")
