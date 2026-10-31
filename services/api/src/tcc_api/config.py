"""Configuração da API, lida do ambiente (prefixo `API_`) e validada na subida.

O padrão é o perfil restritivo (`production`): desenvolvimento e teste precisam ser pedidos de forma explícita,
então uma variável esquecida nunca relaxa a segurança em silêncio.
"""

from __future__ import annotations

import re
from functools import lru_cache
from pathlib import Path
from typing import Literal, Self

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from tcc_api.evm import checksum_address

Environment = Literal["development", "test", "production"]


def default_abi_path(source: Path) -> Path:
    """ABI versionada do repositório (`services/api/src/tcc_api/config.py` -> raiz = parents[4]).

    Na imagem Docker o arquivo fica em `/app/src/tcc_api/config.py`, sem raiz de repositório acima: lá `API_ABI_PATH`
    aponta para a cópia da imagem e este padrão nem chega a ser usado (mas calculá-lo não pode falhar no import).
    """
    parents = source.resolve().parents
    root = parents[4] if len(parents) > 4 else Path("/")
    return root / "packages" / "abi" / "RegistroEnergia.json"


DEFAULT_ABI_PATH = default_abi_path(Path(__file__))
_ORIGIN_PATTERN = re.compile(r"^https?://[^/\s]+$")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="API_", extra="ignore", case_sensitive=False)

    environment: Environment = "production"

    # Papel de aplicação do banco (sem superusuário). As migrações usam outro papel (`API_MIGRATOR_DATABASE_URL`).
    database_url: SecretStr
    rpc_url: str
    chain_id: int = 31337
    energy_registry_address: str
    abi_path: Path = DEFAULT_ABI_PATH

    # Chave operacional do relayer: em produção só por arquivo de segredo; a variável direta é para dev/teste.
    relayer_private_key_file: Path | None = None
    relayer_private_key: SecretStr | None = None

    # Origens exatas aceitas em escritas (CSV). Os dApps usam o mesmo host da API por proxy; a lista não vira CORS.
    allowed_origins: str = ""
    # Quantas entradas, contadas da direita em X-Forwarded-For, pertencem a proxies nossos (0 = usa o socket).
    trusted_proxy_hops: int = Field(default=0, ge=0, le=5)

    cookie_secure: bool = True
    session_idle_minutes: int = Field(default=30, ge=1, le=24 * 60)
    session_absolute_hours: int = Field(default=8, ge=1, le=24 * 30)

    login_pair_max_failures: int = Field(default=5, ge=1)
    login_ip_max_failures: int = Field(default=30, ge=1)
    login_window_minutes: int = Field(default=15, ge=1)

    receipt_timeout_seconds: float = Field(default=20.0, gt=0)
    # O RPC Gateway limita 1200 chamadas/min por IP: sondar o receipt a cada segundo sobra.
    receipt_poll_seconds: float = Field(default=1.0, ge=0.1)
    # Operação enviada que sumiu da cadeia: depois deste tempo repete-se o envio (mesmos bytes, então é seguro)...
    rebroadcast_after_seconds: int = Field(default=30, ge=1)
    # ...e depois deste, a operação é dada como perdida (o usuário repete com nova chave de idempotência).
    operation_drop_after_seconds: int = Field(default=600, ge=30)

    # Padrões do argon2-cffi (perfil de baixa memória da RFC 9106). Testes reduzem os custos.
    argon2_time_cost: int = Field(default=3, ge=1)
    argon2_memory_kib: int = Field(default=65536, ge=8)
    argon2_parallelism: int = Field(default=4, ge=1)

    docs_enabled: bool = False
    log_level: str = "INFO"

    @field_validator("database_url")
    @classmethod
    def _database_url_uses_psycopg(cls, value: SecretStr) -> SecretStr:
        if not value.get_secret_value().startswith("postgresql+psycopg://"):
            raise ValueError("deve começar com postgresql+psycopg://")
        return value

    @field_validator("energy_registry_address")
    @classmethod
    def _registry_address_is_valid(cls, value: str) -> str:
        try:
            return checksum_address(value)
        except ValueError as error:
            raise ValueError(f"endereço EVM inválido: {error}") from error

    @field_validator("allowed_origins")
    @classmethod
    def _origins_are_exact(cls, value: str) -> str:
        for origin in (item.strip() for item in value.split(",") if item.strip()):
            if not _ORIGIN_PATTERN.match(origin):
                raise ValueError(f"origem inválida: {origin!r} (use esquema://host[:porta], sem caminho)")
        return value

    @property
    def origins(self) -> frozenset[str]:
        """Origens permitidas, sem barra final."""
        return frozenset(item.strip().rstrip("/") for item in self.allowed_origins.split(",") if item.strip())

    @property
    def is_production(self) -> bool:
        return self.environment == "production"

    @property
    def session_cookie_name(self) -> str:
        # O prefixo __Host- exige Secure, Path=/ e nenhum Domain: o cookie fica preso ao host exato.
        return "__Host-session" if self.cookie_secure else "session"

    @model_validator(mode="after")
    def _check_environment_rules(self) -> Self:
        if self.relayer_private_key is not None and self.relayer_private_key_file is not None:
            raise ValueError("informe a chave do relayer por arquivo OU por variável, não pelos dois")
        if self.environment != "test" and self.relayer_private_key is None and self.relayer_private_key_file is None:
            raise ValueError(
                "API_RELAYER_PRIVATE_KEY_FILE é obrigatório (a variável direta só vale em desenvolvimento)"
            )
        if self.environment == "production":
            problems: list[str] = []
            if not self.cookie_secure:
                problems.append("API_COOKIE_SECURE=false não é permitido em produção")
            if self.relayer_private_key is not None:
                problems.append("em produção a chave do relayer vem só de API_RELAYER_PRIVATE_KEY_FILE")
            if not self.origins:
                problems.append("API_ALLOWED_ORIGINS é obrigatório em produção")
            if any(not origin.startswith("https://") for origin in self.origins):
                problems.append("API_ALLOWED_ORIGINS deve usar https:// em produção")
            if self.docs_enabled:
                problems.append("API_DOCS_ENABLED=true não é permitido em produção")
            if problems:
                raise ValueError("; ".join(problems))
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()  # os campos obrigatórios vêm do ambiente
