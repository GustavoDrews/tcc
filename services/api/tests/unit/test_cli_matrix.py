"""A matriz impressa pela CLI vem do mesmo código que a API aplica."""

from __future__ import annotations

import pytest

from tcc_api import cli
from tcc_api.models import Role
from tcc_api.security.rbac import ROLE_PERMISSIONS, Permission


def test_matrix_lists_every_permission_with_the_right_marks() -> None:
    lines = cli.rbac_matrix_markdown().splitlines()
    assert lines[0] == "| Permissão | Administrador | Gerente | Funcionário |"
    rows = {line.split("|")[1].strip(" `"): [cell.strip() for cell in line.split("|")[2:5]] for line in lines[2:]}
    assert set(rows) == {permission.value for permission in Permission}
    for permission in Permission:
        expected = [
            "✔" if permission in ROLE_PERMISSIONS[role] else "—" for role in (Role.ADMIN, Role.MANAGER, Role.EMPLOYEE)
        ]
        assert rows[permission.value] == expected


def test_command_prints_the_matrix(capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main(["print-rbac-matrix"]) == 0
    assert capsys.readouterr().out.strip() == cli.rbac_matrix_markdown()
