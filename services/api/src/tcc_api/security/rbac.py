"""Matriz de permissões por papel. Negar por padrão: o que não está na lista do papel não é permitido.

As três listas são explícitas (sem herança em código); um teste confere que admin ⊇ gerente ⊇ funcionário e que a
tabela de `docs/autenticacao-rbac.md` é gerada daqui (`python -m tcc_api.cli print-rbac-matrix`).
"""

from __future__ import annotations

import enum

from tcc_api.models import Role


class Permission(enum.StrEnum):
    # Administração (API)
    USERS_MANAGE = "users.manage"
    AUDIT_READ = "audit.read"
    WALLETS_MANAGE = "wallets.manage"
    GOVERNANCE_CONFIRM = "governance.confirm"
    # Operações do dia a dia (executadas pelo relayer)
    METERS_REGISTER = "meters.register"
    CUSTOMER_ASSIGN = "customer.assign"
    BILLS_CREATE = "bills.create"
    BILLS_CANCEL = "bills.cancel"
    METERS_SET_ACTIVE = "meters.set_active"
    METERS_SET_FIRMWARE_VERSION = "meters.set_firmware_version"
    TAMPER_CLEAR = "tamper.clear"
    CUSTOMER_CHANGE = "customer.change"
    # Histórico de operações
    OPERATIONS_READ_ALL = "operations.read_all"
    OPERATIONS_READ_OWN = "operations.read_own"
    # Só interface: os dados são públicos na cadeia, então estas permissões organizam telas e não protegem dados.
    METERS_READ = "meters.read"
    BILLS_READ = "bills.read"
    REPORTS_READ = "reports.read"
    # Assinada pelo owner no navegador; aqui só diz quem vê o formulário de tarifa.
    TARIFF_SET = "tariff.set"


_EMPLOYEE = frozenset(
    {
        Permission.METERS_READ,
        Permission.BILLS_READ,
        Permission.OPERATIONS_READ_OWN,
        Permission.METERS_REGISTER,
        Permission.CUSTOMER_ASSIGN,
        Permission.BILLS_CREATE,
    }
)

_MANAGER = frozenset(
    {
        Permission.METERS_READ,
        Permission.BILLS_READ,
        Permission.OPERATIONS_READ_OWN,
        Permission.METERS_REGISTER,
        Permission.CUSTOMER_ASSIGN,
        Permission.BILLS_CREATE,
        Permission.REPORTS_READ,
        Permission.OPERATIONS_READ_ALL,
        Permission.BILLS_CANCEL,
        Permission.METERS_SET_ACTIVE,
        Permission.METERS_SET_FIRMWARE_VERSION,
        Permission.TAMPER_CLEAR,
        Permission.CUSTOMER_CHANGE,
    }
)

_ADMIN = frozenset(
    {
        Permission.METERS_READ,
        Permission.BILLS_READ,
        Permission.OPERATIONS_READ_OWN,
        Permission.METERS_REGISTER,
        Permission.CUSTOMER_ASSIGN,
        Permission.BILLS_CREATE,
        Permission.REPORTS_READ,
        Permission.OPERATIONS_READ_ALL,
        Permission.BILLS_CANCEL,
        Permission.METERS_SET_ACTIVE,
        Permission.METERS_SET_FIRMWARE_VERSION,
        Permission.TAMPER_CLEAR,
        Permission.CUSTOMER_CHANGE,
        Permission.USERS_MANAGE,
        Permission.AUDIT_READ,
        Permission.WALLETS_MANAGE,
        Permission.GOVERNANCE_CONFIRM,
        Permission.TARIFF_SET,
    }
)

ROLE_PERMISSIONS: dict[Role, frozenset[Permission]] = {
    Role.EMPLOYEE: _EMPLOYEE,
    Role.MANAGER: _MANAGER,
    Role.ADMIN: _ADMIN,
}


def permissions_for(role: Role) -> frozenset[Permission]:
    """Permissões do papel; papel desconhecido não recebe nada."""
    return ROLE_PERMISSIONS.get(role, frozenset())
