"""A matriz impressa pela CLI vem do mesmo código que a API aplica."""

from __future__ import annotations

import pytest

from tcc_api import cli
from tcc_api.modelos import Perfil
from tcc_api.security.rbac import PERMISSOES_POR_PERFIL, Permissao


def test_matriz_lista_toda_permissao_com_as_marcas_certas() -> None:
    linhas = cli.matriz_rbac_markdown().splitlines()
    assert linhas[0] == "| Permissão | Administrador | Gerente | Funcionário |"
    linhas = {line.split("|")[1].strip(" `"): [cell.strip() for cell in line.split("|")[2:5]] for line in linhas[2:]}
    assert set(linhas) == {permissao.value for permissao in Permissao}
    for permissao in Permissao:
        esperado = [
            "✔" if permissao in PERMISSOES_POR_PERFIL[perfil] else "—"
            for perfil in (Perfil.ADMINISTRADOR, Perfil.GERENTE, Perfil.FUNCIONARIO)
        ]
        assert linhas[permissao.value] == esperado


def test_comando_imprime_a_matriz(capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main(["imprimir-matriz-rbac"]) == 0
    assert capsys.readouterr().out.strip() == cli.matriz_rbac_markdown()
