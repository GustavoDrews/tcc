"""Atalhos dos testes de integração."""

from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from tests.integration.conftest import Account, Database


def login(client: TestClient, account: Account, password: str | None = None) -> dict[str, Any]:
    response = client.post(
        "/api/v1/auth/login", json={"username": account.username, "password": password or account.password}
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def csrf_headers(session: dict[str, Any]) -> dict[str, str]:
    return {"X-CSRF-Token": session["csrfToken"]}


def rows(database: Database, sql: str, **params: Any) -> list[Any]:
    """Consulta de leitura como superusuário (verificação de estado nos testes)."""
    engine = create_engine(database.admin_url)
    try:
        with engine.connect() as connection:
            return list(connection.execute(text(sql), params).all())
    finally:
        engine.dispose()


def execute(database: Database, sql: str, **params: Any) -> None:
    engine = create_engine(database.admin_url)
    try:
        with engine.begin() as connection:
            connection.execute(text(sql), params)
    finally:
        engine.dispose()


def new_client(client: TestClient) -> TestClient:
    """Outro navegador na mesma API (cookies próprios, mesma Origin do dApp)."""
    origin = "http://testserver"
    return TestClient(client.app, base_url=origin, headers={"Origin": origin})
