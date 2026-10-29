"""Token de sessão, hash armazenado e token CSRF derivado."""

from __future__ import annotations

from tcc_api.security.sessions import csrf_matches, csrf_token_for, hash_token, new_session_token


def test_tokens_have_256_bits_and_do_not_repeat() -> None:
    tokens = {new_session_token() for _ in range(200)}
    assert len(tokens) == 200
    assert all(len(token) >= 43 for token in tokens)  # 32 bytes em base64url


def test_stored_hash_is_a_sha256_and_not_the_token() -> None:
    token = new_session_token()
    digest = hash_token(token)
    assert len(digest) == 32
    assert token.encode() not in digest
    assert hash_token(token) == digest


def test_csrf_token_is_stable_per_session_and_differs_between_sessions() -> None:
    first, second = new_session_token(), new_session_token()
    assert csrf_token_for(first) == csrf_token_for(first)
    assert csrf_token_for(first) != csrf_token_for(second)
    assert csrf_token_for(first) != first


def test_csrf_matching() -> None:
    token = new_session_token()
    assert csrf_matches(token, csrf_token_for(token))
    assert not csrf_matches(token, csrf_token_for(new_session_token()))
    assert not csrf_matches(token, None)
    assert not csrf_matches(token, "")
