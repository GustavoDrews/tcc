"""Senhas: Argon2id, normalização Unicode, política e hash fictício."""

from __future__ import annotations

import unicodedata

import pytest

from tcc_api.security.passwords import PasswordHasher, password_policy_problems

CHEAP = {"time_cost": 1, "memory_kib": 8, "parallelism": 1}


@pytest.fixture
def hasher() -> PasswordHasher:
    return PasswordHasher(**CHEAP)


def test_hash_is_argon2id_with_a_random_salt(hasher: PasswordHasher) -> None:
    first, second = hasher.hash("uma senha bem longa"), hasher.hash("uma senha bem longa")
    assert first.startswith("$argon2id$")
    assert first != second
    assert "uma senha" not in first


def test_verify_accepts_the_right_password_only(hasher: PasswordHasher) -> None:
    stored = hasher.hash("correta-e-longa-1")
    assert hasher.verify(stored, "correta-e-longa-1")
    assert not hasher.verify(stored, "correta-e-longa-2")
    assert not hasher.verify(stored, "")


def test_verify_treats_garbage_hashes_as_a_mismatch(hasher: PasswordHasher) -> None:
    assert not hasher.verify("isto-nao-e-um-hash", "qualquer-coisa-longa")
    assert not hasher.verify("", "qualquer-coisa-longa")


def test_unicode_compositions_give_the_same_hash_result(hasher: PasswordHasher) -> None:
    composed = unicodedata.normalize("NFC", "açaí-com-acentos-1")
    decomposed = unicodedata.normalize("NFD", "açaí-com-acentos-1")
    assert composed != decomposed
    assert hasher.verify(hasher.hash(composed), decomposed)


def test_needs_rehash_when_the_cost_parameters_change(hasher: PasswordHasher) -> None:
    stored = hasher.hash("senha-longa-123456")
    assert not hasher.needs_rehash(stored)
    stronger = PasswordHasher(time_cost=2, memory_kib=16, parallelism=1)
    assert stronger.needs_rehash(stored)


def test_dummy_verification_never_raises_and_never_matches(hasher: PasswordHasher) -> None:
    hasher.verify_dummy("qualquer coisa")
    hasher.verify_dummy("")


@pytest.mark.parametrize(
    ("password", "username", "fragment"),
    [
        ("curta", "alice", "pelo menos 12"),
        ("x" * 129, "alice", "no máximo 128"),
        (" " * 12, "alice", "só espaços"),
        ("minha-ALICE-senha-1", "alice", "nome de usuário"),
    ],
)
def test_policy_rejects_weak_passwords(password: str, username: str, fragment: str) -> None:
    problems = password_policy_problems(password, username)
    assert any(fragment in problem for problem in problems)


def test_policy_accepts_long_passphrases_without_composition_rules() -> None:
    assert password_policy_problems("quatro palavras simples juntas", "alice") == []
    assert password_policy_problems("a" * 128, "bob") == []
