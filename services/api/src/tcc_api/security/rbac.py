"""Matriz de permissões por papel. Negar por padrão: o que não está na lista do papel não é permitido.

As três listas são explícitas (sem herança em código); um teste confere que admin ⊇ gerente ⊇ funcionário e que a
tabela de `docs/autenticacao-rbac.md` é gerada daqui (`python -m tcc_api.cli imprimir-matriz-rbac`).
"""

from __future__ import annotations

import enum

from tcc_api.modelos import Perfil


class Permissao(enum.StrEnum):
    # Administração (API)
    USUARIOS_GERENCIAR = "usuarios.gerenciar"
    AUDITORIA_LER = "auditoria.ler"
    CARTEIRAS_GERENCIAR = "carteiras.gerenciar"
    GOVERNANCA_CONFIRMAR = "governanca.confirmar"
    # Operações do dia a dia (executadas pelo relayer)
    MEDIDORES_REGISTRAR = "medidores.registrar"
    CLIENTE_ASSOCIAR = "cliente.associar"
    COBRANCAS_CRIAR = "cobrancas.criar"
    COBRANCAS_CANCELAR = "cobrancas.cancelar"
    MEDIDORES_DEFINIR_ATIVO = "medidores.definir_ativo"
    MEDIDORES_DEFINIR_VERSAO_FIRMWARE = "medidores.definir_versao_firmware"
    VIOLACAO_REGULARIZAR = "violacao.regularizar"
    CLIENTE_TROCAR = "cliente.trocar"
    # Histórico de operações
    OPERACOES_LER_TODAS = "operacoes.ler_todas"
    OPERACOES_LER_PROPRIAS = "operacoes.ler_proprias"
    # Só interface: os dados são públicos na cadeia, então estas permissões organizam telas e não protegem dados.
    MEDIDORES_LER = "medidores.ler"
    COBRANCAS_LER = "cobrancas.ler"
    RELATORIOS_LER = "relatorios.ler"
    # Assinada pelo owner no navegador; aqui só diz quem vê o formulário de tarifa.
    TARIFA_DEFINIR = "tarifa.definir"


_FUNCIONARIO = frozenset(
    {
        Permissao.MEDIDORES_LER,
        Permissao.COBRANCAS_LER,
        Permissao.OPERACOES_LER_PROPRIAS,
        Permissao.MEDIDORES_REGISTRAR,
        Permissao.CLIENTE_ASSOCIAR,
        Permissao.COBRANCAS_CRIAR,
    }
)

_GERENTE = frozenset(
    {
        Permissao.MEDIDORES_LER,
        Permissao.COBRANCAS_LER,
        Permissao.OPERACOES_LER_PROPRIAS,
        Permissao.MEDIDORES_REGISTRAR,
        Permissao.CLIENTE_ASSOCIAR,
        Permissao.COBRANCAS_CRIAR,
        Permissao.RELATORIOS_LER,
        Permissao.OPERACOES_LER_TODAS,
        Permissao.COBRANCAS_CANCELAR,
        Permissao.MEDIDORES_DEFINIR_ATIVO,
        Permissao.MEDIDORES_DEFINIR_VERSAO_FIRMWARE,
        Permissao.VIOLACAO_REGULARIZAR,
        Permissao.CLIENTE_TROCAR,
    }
)

_ADMINISTRADOR = frozenset(
    {
        Permissao.MEDIDORES_LER,
        Permissao.COBRANCAS_LER,
        Permissao.OPERACOES_LER_PROPRIAS,
        Permissao.MEDIDORES_REGISTRAR,
        Permissao.CLIENTE_ASSOCIAR,
        Permissao.COBRANCAS_CRIAR,
        Permissao.RELATORIOS_LER,
        Permissao.OPERACOES_LER_TODAS,
        Permissao.COBRANCAS_CANCELAR,
        Permissao.MEDIDORES_DEFINIR_ATIVO,
        Permissao.MEDIDORES_DEFINIR_VERSAO_FIRMWARE,
        Permissao.VIOLACAO_REGULARIZAR,
        Permissao.CLIENTE_TROCAR,
        Permissao.USUARIOS_GERENCIAR,
        Permissao.AUDITORIA_LER,
        Permissao.CARTEIRAS_GERENCIAR,
        Permissao.GOVERNANCA_CONFIRMAR,
        Permissao.TARIFA_DEFINIR,
    }
)

PERMISSOES_POR_PERFIL: dict[Perfil, frozenset[Permissao]] = {
    Perfil.FUNCIONARIO: _FUNCIONARIO,
    Perfil.GERENTE: _GERENTE,
    Perfil.ADMINISTRADOR: _ADMINISTRADOR,
}


def permissoes_de(perfil: Perfil) -> frozenset[Permissao]:
    """Permissões do papel; papel desconhecido não recebe nada."""
    return PERMISSOES_POR_PERFIL.get(perfil, frozenset())
