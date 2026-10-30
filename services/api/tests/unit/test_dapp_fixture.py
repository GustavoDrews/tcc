"""O dApp testa as telas com a lista de permissões de cada perfil. Esta cópia não pode divergir da matriz da API."""

from __future__ import annotations

import json

from tcc_api.security.rbac import ROLE_PERMISSIONS
from tests.support import REPO_ROOT

FIXTURE = REPO_ROOT / "apps" / "distributor" / "src" / "test" / "rolePermissions.json"


def test_the_dapp_fixture_equals_the_api_matrix() -> None:
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    expected = {
        role.value: sorted(permission.value for permission in permissions)
        for role, permissions in ROLE_PERMISSIONS.items()
    }
    assert fixture == expected, "regenere apps/distributor/src/test/rolePermissions.json (docs/manutencao.md)"
