"""A documentação versionada acompanha o código: o que muda na API precisa mudar nos documentos, ou o teste falha."""

from __future__ import annotations

from tcc_api.cli import matriz_rbac_markdown, openapi_json
from tests.suporte import RAIZ_REPO

REGENERAR_OPENAPI = "regenere: uv run python -m tcc_api.cli imprimir-openapi > ../../docs/api/openapi.json"


def test_copia_do_openapi_bate_com_o_codigo() -> None:
    versionado = (RAIZ_REPO / "docs" / "api" / "openapi.json").read_text(encoding="utf-8")
    assert openapi_json() == versionado, REGENERAR_OPENAPI


def test_matriz_rbac_dos_docs_bate_com_o_codigo() -> None:
    documento = (RAIZ_REPO / "docs" / "autenticacao-rbac.md").read_text(encoding="utf-8")
    inicio, fim = "<!-- matriz-rbac:inicio -->", "<!-- matriz-rbac:fim -->"
    assert inicio in documento
    assert fim in documento
    bloco = documento.split(inicio, 1)[1].split(fim, 1)[0].strip()
    assert bloco == matriz_rbac_markdown(), "regenere: uv run python -m tcc_api.cli imprimir-matriz-rbac"
