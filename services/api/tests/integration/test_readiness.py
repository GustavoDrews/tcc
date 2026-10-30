"""Prontidão e subida segura: contrato certo, relayer autorizado e nunca igual ao owner."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from tcc_api.config import DEFAULT_ABI_PATH, Settings
from tcc_api.main import create_app
from tests.integration import chain_env as chain_module
from tests.integration.chain_env import ChainEnv
from tests.integration.conftest import Database


def _settings(database: Database, env: ChainEnv, **overrides: object) -> Settings:
    base: dict[str, object] = {
        "environment": "test",
        "database_url": database.app_url,
        "rpc_url": env.url,
        "energy_registry_address": env.address,
        "relayer_private_key": env.relayer.key.hex(),
        "argon2_time_cost": 1,
        "argon2_memory_kib": 8,
        "argon2_parallelism": 1,
    }
    return Settings(**{**base, **overrides})  # type: ignore[arg-type]


def _readyz(settings: Settings) -> tuple[int, dict[str, object]]:
    with TestClient(create_app(settings)) as client:
        response = client.get("/readyz")
    return response.status_code, response.json()


def test_everything_ready(database: Database, chain_env: ChainEnv) -> None:
    status, body = _readyz(_settings(database, chain_env))
    assert status == 200
    assert body["checks"] == {
        "database": "ok",
        "migrations": "ok",
        "database_role": "ok",
        "rpc": "ok",
        "contract": "ok",
        "relayer": "ok",
    }


def test_a_relayer_that_the_owner_did_not_authorize_is_not_ready(database: Database, chain_env: ChainEnv) -> None:
    chain_env.owner_tx(chain_env.contract.functions.revokeOperator(chain_env.relayer.address))
    status, body = _readyz(_settings(database, chain_env))
    assert (status, body["checks"]["relayer"]) == (503, "not_authorized")  # type: ignore[index]


def test_an_unreachable_node_is_reported_without_leaking_details(database: Database, chain_env: ChainEnv) -> None:
    status, body = _readyz(_settings(database, chain_env, rpc_url="http://127.0.0.1:1"))
    assert status == 503
    assert body["checks"] == {  # type: ignore[comparison-overlap]
        "database": "ok",
        "migrations": "ok",
        "database_role": "ok",
        "rpc": "unavailable",
        "contract": "unknown",
        "relayer": "unknown",
    }
    assert "127.0.0.1" not in json.dumps(body)


def test_a_contract_without_the_operator_role_is_invalid(
    database: Database, chain_env: ChainEnv, tmp_path: Path
) -> None:
    old_abi = [entry for entry in json.loads(DEFAULT_ABI_PATH.read_text()) if "perator" not in entry.get("name", "")]
    path = tmp_path / "abi-antiga.json"
    path.write_text(json.dumps(old_abi))
    status, body = _readyz(_settings(database, chain_env, abi_path=path))
    assert (status, body["checks"]["contract"]) == (503, "invalid")  # type: ignore[index]


def test_no_contract_at_the_configured_address_or_wrong_network_is_invalid(
    database: Database, chain_env: ChainEnv
) -> None:
    nowhere = _readyz(_settings(database, chain_env, energy_registry_address="0x" + "12" * 20))
    wrong_network = _readyz(_settings(database, chain_env, chain_id=1))
    assert nowhere[1]["checks"]["contract"] == "invalid"  # type: ignore[index]
    assert wrong_network[1]["checks"]["contract"] == "invalid"  # type: ignore[index]


def test_without_a_relayer_key_the_api_runs_but_is_not_ready(database: Database, chain_env: ChainEnv) -> None:
    status, body = _readyz(_settings(database, chain_env, relayer_private_key=None))
    assert (status, body["checks"]["relayer"]) == (503, "not_configured")  # type: ignore[index]


def test_the_api_refuses_to_start_when_the_relayer_is_the_owner(database: Database, anvil_url: str) -> None:
    same = chain_module.deploy(anvil_url, relayer_is_owner=True)
    with pytest.raises(RuntimeError, match="relayer é a do owner"), TestClient(create_app(_settings(database, same))):
        pass


def test_the_api_starts_when_the_node_is_down_and_reports_it_later(database: Database, chain_env: ChainEnv) -> None:
    settings = _settings(database, chain_env, rpc_url="http://127.0.0.1:1")
    with TestClient(create_app(settings)) as client:  # a conferência do owner fica para o /readyz
        assert client.get("/healthz").status_code == 200
