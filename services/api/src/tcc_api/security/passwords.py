"""Senhas: Argon2id (argon2-cffi), política de tamanho e verificação de tempo equalizado.

Nunca há armazenamento reversível: o banco guarda só a string PHC do Argon2id (parâmetros, sal e hash).
"""

from __future__ import annotations

import secrets
import unicodedata

from argon2 import PasswordHasher as Argon2PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

MIN_PASSWORD_LENGTH = 12
MAX_PASSWORD_LENGTH = 128


def _normalize(password: str) -> str:
    # NFKC: a mesma senha digitada com composições Unicode diferentes gera o mesmo hash.
    return unicodedata.normalize("NFKC", password)


class PasswordHasher:
    def __init__(self, *, time_cost: int, memory_kib: int, parallelism: int) -> None:
        # Argon2id é o tipo padrão do argon2-cffi.
        self._argon2 = Argon2PasswordHasher(time_cost=time_cost, memory_cost=memory_kib, parallelism=parallelism)
        # Hash fictício, com os mesmos custos: usuário inexistente gasta o mesmo tempo que senha errada.
        self._dummy_hash = self._argon2.hash(secrets.token_urlsafe(24))

    def hash(self, password: str) -> str:
        return self._argon2.hash(_normalize(password))

    def verify(self, stored_hash: str, password: str) -> bool:
        try:
            return bool(self._argon2.verify(stored_hash, _normalize(password)))
        except (VerificationError, InvalidHashError):
            return False

    def verify_dummy(self, password: str) -> None:
        self.verify(self._dummy_hash, password)

    def needs_rehash(self, stored_hash: str) -> bool:
        return self._argon2.check_needs_rehash(stored_hash)


def password_policy_problems(password: str, username: str) -> list[str]:
    """Problemas da senha nova (lista vazia = aceita). Comprimento vale mais que composição (NIST SP 800-63B)."""
    problems: list[str] = []
    if len(password) < MIN_PASSWORD_LENGTH:
        problems.append(f"A senha deve ter pelo menos {MIN_PASSWORD_LENGTH} caracteres.")
    if len(password) > MAX_PASSWORD_LENGTH:
        problems.append(f"A senha deve ter no máximo {MAX_PASSWORD_LENGTH} caracteres.")
    if not password.strip():
        problems.append("A senha não pode ser só espaços.")
    if username and username.lower() in password.lower():
        problems.append("A senha não pode conter o nome de usuário.")
    return problems
