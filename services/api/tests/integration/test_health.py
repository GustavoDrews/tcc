"""Vida e prontidão da API contra um PostgreSQL real."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from tcc_api.config import Settings
from tcc_api.main import create_app
from tests.integration.conftest import REGISTRY_ADDRESS, Database


def test_healthz_is_always_ok(client: TestClient) -> None:
    response = client.get("/healthz")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_readyz_is_ready_when_the_database_and_the_chain_are_fine(chain_client: TestClient) -> None:
    response = chain_client.get("/readyz")
    assert response.status_code == 200
    assert response.json() == {
        "status": "ready",
        "checks": {
            "database": "ok",
            "migrations": "ok",
            "database_role": "ok",
            "rpc": "ok",
            "contract": "ok",
            "relayer": "ok",
        },
    }


def test_readyz_is_not_ready_while_the_node_is_unreachable(client: TestClient) -> None:
    response = client.get("/readyz")  # o `client` comum aponta para um nó que não existe
    assert response.status_code == 503
    checks = response.json()["checks"]
    assert (checks["database"], checks["migrations"], checks["rpc"]) == ("ok", "ok", "unavailable")


def test_readyz_reports_outdated_migrations(client: TestClient, database: Database) -> None:
    engine = create_engine(database.admin_url)
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num = '0000'"))
    engine.dispose()
    response = client.get("/readyz")
    assert response.status_code == 503
    assert response.json()["checks"]["migrations"] == "outdated"


def test_readyz_does_not_leak_details_when_the_database_is_down(database: Database) -> None:
    broken = database.app_url.replace("127.0.0.1:", "127.0.0.1:1")  # porta inexistente
    settings = Settings(
        environment="test",
        database_url=broken,  # type: ignore[arg-type]
        rpc_url="http://127.0.0.1:1",
        energy_registry_address=REGISTRY_ADDRESS,
    )
    with TestClient(create_app(settings)) as client:
        response = client.get("/readyz")
    assert response.status_code == 503
    body = response.json()
    assert body["status"] == "unavailable"
    assert {key: body["checks"][key] for key in ("database", "migrations", "database_role")} == {
        "database": "unavailable",
        "migrations": "unknown",
        "database_role": "unknown",
    }
    assert "127.0.0.1" not in response.text  # nenhum host, porta ou texto de exceção na resposta


def test_readyz_refuses_a_superuser_role_in_production(database: Database, tmp_path: Path) -> None:
    key_file = tmp_path / "relayer_key"
    key_file.write_text("0x" + "ab" * 32)
    settings = Settings(
        environment="production",
        database_url=database.admin_url,  # type: ignore[arg-type]  # superusuário de propósito
        rpc_url="http://127.0.0.1:1",
        energy_registry_address=REGISTRY_ADDRESS,
        relayer_private_key_file=key_file,
        allowed_origins="https://distribuidora.exemplo.test",
    )
    with TestClient(create_app(settings)) as client:
        response = client.get("/readyz")
    assert response.status_code == 503
    assert response.json()["checks"]["database_role"] == "superuser"


def test_unknown_route_uses_the_error_format(client: TestClient) -> None:
    response = client.get("/nao-existe", headers={"x-request-id": "abcdefgh-1234"})
    assert response.status_code == 404
    body = response.json()["error"]
    assert body["code"] == "not_found"
    assert body["requestId"] == "abcdefgh-1234"
    assert response.headers["x-request-id"] == "abcdefgh-1234"
    assert response.headers["x-content-type-options"] == "nosniff"
