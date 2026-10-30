"""Chave do relayer: formatos aceitos e nada de segredo em mensagens ou representações."""

from __future__ import annotations

from pathlib import Path

import pytest

from tcc_api.chain.keys import RelayerKeyError, load_relayer_account
from tcc_api.chain.relayer import Relayer
from tcc_api.config import Settings

KEY = "0x" + "ab" * 32


def _settings(**overrides: object) -> Settings:
    base: dict[str, object] = {
        "environment": "test",
        "database_url": "postgresql+psycopg://app@127.0.0.1:1/x_test",
        "rpc_url": "http://127.0.0.1:1",
        "energy_registry_address": "0x5FbDB2315678afecb367f032d93F642f64180aa3",
    }
    return Settings(_env_file=None, **{**base, **overrides})  # type: ignore[arg-type]


def test_key_from_a_file_with_or_without_prefix_and_trailing_newline(tmp_path: Path) -> None:
    first = tmp_path / "with_prefix"
    first.write_text(KEY + "\n")
    second = tmp_path / "without_prefix"
    second.write_text(KEY[2:])
    one = load_relayer_account(_settings(relayer_private_key_file=first))
    two = load_relayer_account(_settings(relayer_private_key_file=second))
    assert one.address == two.address


def test_key_from_the_development_variable() -> None:
    assert load_relayer_account(_settings(relayer_private_key=KEY)).address.startswith("0x")


@pytest.mark.parametrize("raw", ["", "0x1234", "xyz" * 22, "0x" + "g" * 64, KEY + "00"])
def test_malformed_keys_are_refused_without_echoing_them(tmp_path: Path, raw: str) -> None:
    path = tmp_path / "key"
    path.write_text(raw)
    with pytest.raises(RelayerKeyError) as error:
        load_relayer_account(_settings(relayer_private_key_file=path))
    assert raw not in str(error.value) or raw == ""
    assert "ab" * 32 not in str(error.value)


def test_missing_file_and_missing_configuration(tmp_path: Path) -> None:
    with pytest.raises(RelayerKeyError, match="ler o arquivo"):
        load_relayer_account(_settings(relayer_private_key_file=tmp_path / "nao-existe"))
    with pytest.raises(RelayerKeyError, match="não está configurada"):
        load_relayer_account(_settings())


def test_the_key_never_appears_in_representations() -> None:
    account = load_relayer_account(_settings(relayer_private_key=KEY))
    relayer = Relayer(account)
    assert relayer.address in repr(relayer)
    assert "ab" * 32 not in repr(relayer)
    assert "ab" * 32 not in str(relayer)
    settings = _settings(relayer_private_key=KEY)
    assert "ab" * 32 not in repr(settings)
    assert "ab" * 32 not in str(settings.model_dump())
