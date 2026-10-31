"""Matriz de permissões: explícita, hierárquica na prática e sem permissão órfã."""

from __future__ import annotations

from tcc_api.modelos import Perfil
from tcc_api.security.rbac import PERMISSOES_POR_PERFIL, Permissao, permissoes_de

ADMIN_ONLY = {
    Permissao.USUARIOS_GERENCIAR,
    Permissao.AUDITORIA_LER,
    Permissao.CARTEIRAS_GERENCIAR,
    Permissao.GOVERNANCA_CONFIRMAR,
    Permissao.TARIFA_DEFINIR,
}
MANAGER_AND_ABOVE = {
    Permissao.RELATORIOS_LER,
    Permissao.OPERACOES_LER_TODAS,
    Permissao.COBRANCAS_CANCELAR,
    Permissao.MEDIDORES_DEFINIR_ATIVO,
    Permissao.MEDIDORES_DEFINIR_VERSAO_FIRMWARE,
    Permissao.VIOLACAO_REGULARIZAR,
    Permissao.CLIENTE_TROCAR,
}
FUNCIONARIO = {
    Permissao.MEDIDORES_LER,
    Permissao.COBRANCAS_LER,
    Permissao.OPERACOES_LER_PROPRIAS,
    Permissao.MEDIDORES_REGISTRAR,
    Permissao.CLIENTE_ASSOCIAR,
    Permissao.COBRANCAS_CRIAR,
}


def test_cada_perfil_tem_exatamente_as_permissoes_documentadas() -> None:
    assert permissoes_de(Perfil.FUNCIONARIO) == FUNCIONARIO
    assert permissoes_de(Perfil.GERENTE) == FUNCIONARIO | MANAGER_AND_ABOVE
    assert permissoes_de(Perfil.ADMINISTRADOR) == FUNCIONARIO | MANAGER_AND_ABOVE | ADMIN_ONLY


def test_todo_perfil_esta_coberto_e_nada_fica_orfao() -> None:
    assert set(PERMISSOES_POR_PERFIL) == set(Perfil)
    granted = set().union(*PERMISSOES_POR_PERFIL.values())
    assert granted == set(Permissao)


def test_funcionario_nao_administra_nem_faz_operacoes_de_gerente() -> None:
    funcionario = permissoes_de(Perfil.FUNCIONARIO)
    assert not funcionario & ADMIN_ONLY
    assert not funcionario & MANAGER_AND_ABOVE


def test_gerente_nao_administra() -> None:
    assert not permissoes_de(Perfil.GERENTE) & ADMIN_ONLY


def test_cadastrar_medidor_sempre_vem_com_associar_cliente() -> None:
    # O cadastro tem dois passos: sem `cliente.associar` o segundo daria 403 e o medidor ficaria sem cliente.
    for perfil, permissoes in PERMISSOES_POR_PERFIL.items():
        if Permissao.MEDIDORES_REGISTRAR in permissoes:
            assert Permissao.CLIENTE_ASSOCIAR in permissoes, perfil


def test_perfil_desconhecido_nao_recebe_nada() -> None:
    assert permissoes_de("estagiario") == frozenset()  # type: ignore[arg-type]


def test_tarifa_e_usuarios_sao_so_do_administrador() -> None:
    for perfil in (Perfil.FUNCIONARIO, Perfil.GERENTE):
        assert Permissao.TARIFA_DEFINIR not in permissoes_de(perfil)
        assert Permissao.USUARIOS_GERENCIAR not in permissoes_de(perfil)
