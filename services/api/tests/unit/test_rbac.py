"""Matriz de permissões: explícita, hierárquica na prática e sem permissão órfã."""

from __future__ import annotations

from tcc_api.models import Role
from tcc_api.security.rbac import ROLE_PERMISSIONS, Permission, permissions_for

ADMIN_ONLY = {
    Permission.USERS_MANAGE,
    Permission.AUDIT_READ,
    Permission.WALLETS_MANAGE,
    Permission.GOVERNANCE_CONFIRM,
    Permission.TARIFF_SET,
}
MANAGER_AND_ABOVE = {
    Permission.REPORTS_READ,
    Permission.OPERATIONS_READ_ALL,
    Permission.BILLS_CANCEL,
    Permission.METERS_SET_ACTIVE,
    Permission.METERS_SET_FIRMWARE_VERSION,
    Permission.TAMPER_CLEAR,
    Permission.CUSTOMER_CHANGE,
}
EMPLOYEE = {
    Permission.METERS_READ,
    Permission.BILLS_READ,
    Permission.OPERATIONS_READ_OWN,
    Permission.METERS_REGISTER,
    Permission.CUSTOMER_ASSIGN,
    Permission.BILLS_CREATE,
}


def test_each_role_has_exactly_the_documented_permissions() -> None:
    assert permissions_for(Role.EMPLOYEE) == EMPLOYEE
    assert permissions_for(Role.MANAGER) == EMPLOYEE | MANAGER_AND_ABOVE
    assert permissions_for(Role.ADMIN) == EMPLOYEE | MANAGER_AND_ABOVE | ADMIN_ONLY


def test_every_role_is_covered_and_nothing_is_orphaned() -> None:
    assert set(ROLE_PERMISSIONS) == set(Role)
    granted = set().union(*ROLE_PERMISSIONS.values())
    assert granted == set(Permission)


def test_employee_cannot_administer_or_run_manager_only_operations() -> None:
    employee = permissions_for(Role.EMPLOYEE)
    assert not employee & ADMIN_ONLY
    assert not employee & MANAGER_AND_ABOVE


def test_manager_cannot_administer() -> None:
    assert not permissions_for(Role.MANAGER) & ADMIN_ONLY


def test_registering_a_meter_always_comes_with_assigning_its_customer() -> None:
    # O cadastro tem dois passos: sem `customer.assign` o segundo daria 403 e o medidor ficaria sem cliente.
    for role, permissions in ROLE_PERMISSIONS.items():
        if Permission.METERS_REGISTER in permissions:
            assert Permission.CUSTOMER_ASSIGN in permissions, role


def test_unknown_role_gets_nothing() -> None:
    assert permissions_for("estagiario") == frozenset()  # type: ignore[arg-type]


def test_tariff_and_user_management_are_admin_only() -> None:
    for role in (Role.EMPLOYEE, Role.MANAGER):
        assert Permission.TARIFF_SET not in permissions_for(role)
        assert Permission.USERS_MANAGE not in permissions_for(role)
