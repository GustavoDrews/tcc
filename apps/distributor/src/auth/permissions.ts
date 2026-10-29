// Nomes iguais aos da API (services/api/src/tcc_api/security/rbac.py). A interface NÃO decide acesso: ela só consome
// a lista que o servidor devolve em /auth/me; a autorização de verdade é imposta pela API.
export const PERMISSIONS = {
  usersManage: "users.manage",
  auditRead: "audit.read",
  walletsManage: "wallets.manage",
  governanceConfirm: "governance.confirm",
  metersRegister: "meters.register",
  customerAssign: "customer.assign",
  billsCreate: "bills.create",
  billsCancel: "bills.cancel",
  metersSetActive: "meters.set_active",
  metersSetFirmwareVersion: "meters.set_firmware_version",
  tamperClear: "tamper.clear",
  customerChange: "customer.change",
  operationsReadAll: "operations.read_all",
  operationsReadOwn: "operations.read_own",
  metersRead: "meters.read",
  billsRead: "bills.read",
  reportsRead: "reports.read",
  tariffSet: "tariff.set"
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
export type Role = "admin" | "manager" | "employee";

export const roleLabels: Record<Role, string> = {
  admin: "Administrador",
  manager: "Gerente",
  employee: "Funcionário"
};
