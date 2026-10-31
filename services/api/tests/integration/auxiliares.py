"""Atalhos dos testes de integração."""

from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from tests.integration.conftest import Account, Banco


def entrar(navegador_teste: TestClient, account: Account, senha: str | None = None) -> dict[str, Any]:
    resposta = navegador_teste.post(
        "/api/v1/autenticacao/entrar", json={"usuario": account.usuario, "senha": senha or account.senha}
    )
    assert resposta.status_code == 200, resposta.text
    corpo: dict[str, Any] = resposta.json()
    return corpo


def cabecalhos_csrf(sessao: dict[str, Any]) -> dict[str, str]:
    return {"X-CSRF-Token": sessao["tokenCsrf"]}


def linhas(banco: Banco, sql: str, **parametros: Any) -> list[Any]:
    """Consulta de leitura como superusuário (verificação de estado nos testes)."""
    engine = create_engine(banco.url_admin)
    try:
        with engine.connect() as conexao:
            return list(conexao.execute(text(sql), parametros).all())
    finally:
        engine.dispose()


def executar(banco: Banco, sql: str, **parametros: Any) -> None:
    engine = create_engine(banco.url_admin)
    try:
        with engine.begin() as conexao:
            conexao.execute(text(sql), parametros)
    finally:
        engine.dispose()


def novo_navegador(navegador_teste: TestClient) -> TestClient:
    """Outro navegador na mesma API (cookies próprios, mesma Origin do dApp)."""
    origem = "http://testserver"
    return TestClient(navegador_teste.app, base_url=origem, headers={"Origin": origem})
