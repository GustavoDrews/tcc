"""A documentação versionada acompanha o código: o que muda na API precisa mudar nos documentos, ou o teste falha."""

from __future__ import annotations

from tcc_api.cli import openapi_json, rbac_matrix_markdown
from tests.support import REPO_ROOT

REGENERATE_OPENAPI = "regenere: uv run python -m tcc_api.cli print-openapi > ../../docs/api/openapi.json"


def test_openapi_snapshot_matches_the_code() -> None:
    versioned = (REPO_ROOT / "docs" / "api" / "openapi.json").read_text(encoding="utf-8")
    assert openapi_json() == versioned, REGENERATE_OPENAPI


def test_rbac_matrix_in_the_docs_matches_the_code() -> None:
    document = (REPO_ROOT / "docs" / "autenticacao-rbac.md").read_text(encoding="utf-8")
    start, end = "<!-- rbac-matrix:start -->", "<!-- rbac-matrix:end -->"
    assert start in document
    assert end in document
    block = document.split(start, 1)[1].split(end, 1)[0].strip()
    assert block == rbac_matrix_markdown(), "regenere: uv run python -m tcc_api.cli print-rbac-matrix"
