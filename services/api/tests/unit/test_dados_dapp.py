"""O dApp testa as telas com a lista de permissões de cada perfil. Esta cópia não pode divergir da matriz da API."""

from __future__ import annotations

import json

from tcc_api.security.rbac import PERMISSOES_POR_PERFIL
from tests.suporte import RAIZ_REPO

DADOS = RAIZ_REPO / "apps" / "distributor" / "src" / "test" / "permissoesPerfis.json"


def test_dados_do_dapp_iguais_a_matriz_da_api() -> None:
    fixture = json.loads(DADOS.read_text(encoding="utf-8"))
    esperado = {
        perfil.value: sorted(permissao.value for permissao in permissoes)
        for perfil, permissoes in PERMISSOES_POR_PERFIL.items()
    }
    assert fixture == esperado, "regenere apps/distributor/src/test/permissoesPerfis.json (docs/manutencao.md)"
