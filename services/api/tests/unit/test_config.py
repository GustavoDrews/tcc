"""Configuração fail-fast: o perfil de produção recusa combinações inseguras."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from tcc_api.config import Settings, default_abi_path

REGISTRY = "0x5FbDB2315678afecb367f032d93F642f64180aa3"
BASE: dict[str, Any] = {
    "database_url": "postgresql+psycopg://app:segredo-do-banco@db:5432/tcc",
    "rpc_url": "http://rpc-gateway:8080",
    "energy_registry_address": REGISTRY,
}
PRODUCTION: dict[str, Any] = {
    **BASE,
    "environment": "production",
    "relayer_private_key_file": "/run/secrets/relayer_key",
    "allowed_origins": "https://distribuidora.exemplo.test",
}


def _build(**overrides: Any) -> Settings:
    return Settings(_env_file=None, **{**PRODUCTION, **overrides})


def test_valid_production_settings() -> None:
    settings = _build()
    assert settings.is_production
    assert settings.cookie_secure is True
    assert settings.docs_enabled is False
    assert settings.origins == frozenset({"https://distribuidora.exemplo.test"})


def test_default_environment_is_production() -> None:
    with pytest.raises(ValidationError, match="API_RELAYER_PRIVATE_KEY_FILE"):
        Settings(_env_file=None, **BASE)


def test_secret_values_are_not_in_repr() -> None:
    settings = _build()
    assert "segredo-do-banco" not in repr(settings)
    assert "segredo-do-banco" not in str(settings.model_dump())


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"cookie_secure": False}, "API_COOKIE_SECURE"),
        (
            {"relayer_private_key_file": None, "relayer_private_key": "0x" + "11" * 32},
            "só de API_RELAYER_PRIVATE_KEY_FILE",
        ),
        ({"allowed_origins": ""}, "API_ALLOWED_ORIGINS é obrigatório"),
        ({"allowed_origins": "http://distribuidora.exemplo.test"}, "https://"),
        ({"docs_enabled": True}, "API_DOCS_ENABLED"),
    ],
)
def test_production_rejects_insecure_combinations(overrides: dict[str, Any], message: str) -> None:
    with pytest.raises(ValidationError, match=message):
        _build(**overrides)


def test_both_relayer_key_sources_are_ambiguous() -> None:
    with pytest.raises(ValidationError, match="OU por variável"):
        _build(environment="development", relayer_private_key="0x" + "11" * 32)


def test_development_may_use_the_key_variable_and_plain_http() -> None:
    settings = Settings(
        _env_file=None,
        **BASE,
        environment="development",
        relayer_private_key="0x" + "11" * 32,
        cookie_secure=False,
        allowed_origins="http://127.0.0.1:5174",
        docs_enabled=True,
    )
    assert not settings.is_production
    assert settings.origins == frozenset({"http://127.0.0.1:5174"})


def test_test_environment_does_not_need_a_relayer() -> None:
    assert Settings(_env_file=None, **BASE, environment="test").environment == "test"


def test_development_still_needs_a_relayer() -> None:
    with pytest.raises(ValidationError, match="API_RELAYER_PRIVATE_KEY_FILE"):
        Settings(_env_file=None, **BASE, environment="development")


@pytest.mark.parametrize(
    "origin",
    ["https://exemplo.test/caminho", "ftp://exemplo.test", "exemplo.test", "https://"],
)
def test_origins_must_be_exact(origin: str) -> None:
    with pytest.raises(ValidationError, match="origem inválida"):
        _build(allowed_origins=origin)


def test_origins_are_normalized_without_trailing_slash_noise() -> None:
    settings = _build(allowed_origins="https://a.exemplo.test, https://b.exemplo.test")
    assert settings.origins == frozenset({"https://a.exemplo.test", "https://b.exemplo.test"})


@pytest.mark.parametrize("address", ["0x" + "0" * 40, "nao-e-endereco", "0x123"])
def test_registry_address_must_be_a_real_address(address: str) -> None:
    with pytest.raises(ValidationError, match="endereço EVM"):
        _build(energy_registry_address=address)


def test_registry_address_is_checksummed() -> None:
    assert _build(energy_registry_address=REGISTRY.lower()).energy_registry_address == REGISTRY


def test_database_url_must_use_the_psycopg_driver() -> None:
    with pytest.raises(ValidationError, match="postgresql\\+psycopg"):
        _build(database_url="postgresql://app@db/tcc")


def test_values_are_read_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("API_ENVIRONMENT", "test")
    monkeypatch.setenv("API_DATABASE_URL", BASE["database_url"])
    monkeypatch.setenv("API_RPC_URL", BASE["rpc_url"])
    monkeypatch.setenv("API_ENERGY_REGISTRY_ADDRESS", REGISTRY)
    monkeypatch.setenv("API_SESSION_IDLE_MINUTES", "10")
    settings = Settings()  # type: ignore[call-arg]
    assert settings.environment == "test"
    assert settings.session_idle_minutes == 10


def test_default_abi_path_points_to_the_repository_abi() -> None:
    path = default_abi_path(Path("/repo/services/api/src/tcc_api/config.py"))
    assert path == Path("/repo/packages/abi/RegistroEnergia.json")


def test_default_abi_path_does_not_fail_inside_the_container_image() -> None:
    # Na imagem o módulo fica em /app/src/tcc_api: não há raiz de repositório e o import não pode quebrar.
    assert default_abi_path(Path("/app/src/tcc_api/config.py")).name == "RegistroEnergia.json"
