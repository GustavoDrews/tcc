"""Senhas: Argon2id (argon2-cffi), política de tamanho e verificação de tempo equalizado.

Nunca há armazenamento reversível: o banco guarda só a string PHC do Argon2id (parâmetros, sal e hash).
"""

from __future__ import annotations

import secrets
import unicodedata

from argon2 import PasswordHasher as Argon2PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

TAMANHO_MINIMO_SENHA = 12
TAMANHO_MAXIMO_SENHA = 128


def _normalizar(senha: str) -> str:
    # NFKC: a mesma senha digitada com composições Unicode diferentes gera o mesmo hash.
    return unicodedata.normalize("NFKC", senha)


class HasherSenha:
    def __init__(self, *, custo_tempo: int, memoria_kib: int, paralelismo: int) -> None:
        # Argon2id é o tipo padrão do argon2-cffi.
        self._argon2 = Argon2PasswordHasher(time_cost=custo_tempo, memory_cost=memoria_kib, parallelism=paralelismo)
        # Hash fictício, com os mesmos custos: usuário inexistente gasta o mesmo tempo que senha errada.
        self._hash_ficticio = self._argon2.hash(secrets.token_urlsafe(24))

    def hash(self, senha: str) -> str:
        return self._argon2.hash(_normalizar(senha))

    def verify(self, hash_gravado: str, senha: str) -> bool:
        try:
            return bool(self._argon2.verify(hash_gravado, _normalizar(senha)))
        except (VerificationError, InvalidHashError):
            return False

    def verificar_ficticio(self, senha: str) -> None:
        self.verify(self._hash_ficticio, senha)

    def precisa_rehash(self, hash_gravado: str) -> bool:
        return self._argon2.check_needs_rehash(hash_gravado)


def problemas_politica_senha(senha: str, nome_usuario: str) -> list[str]:
    """Problemas da senha nova (lista vazia = aceita). Comprimento vale mais que composição (NIST SP 800-63B)."""
    problemas: list[str] = []
    if len(senha) < TAMANHO_MINIMO_SENHA:
        problemas.append(f"A senha deve ter pelo menos {TAMANHO_MINIMO_SENHA} caracteres.")
    if len(senha) > TAMANHO_MAXIMO_SENHA:
        problemas.append(f"A senha deve ter no máximo {TAMANHO_MAXIMO_SENHA} caracteres.")
    if not senha.strip():
        problemas.append("A senha não pode ser só espaços.")
    if nome_usuario and nome_usuario.lower() in senha.lower():
        problemas.append("A senha não pode conter o nome de usuário.")
    return problemas
