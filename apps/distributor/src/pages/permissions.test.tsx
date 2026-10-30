// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PERMISSIONS, type Permission } from "../auth/permissions";
import type { AdminActions } from "../App";
import type { RegistrySnapshot } from "../blockchain/registry";
import { CUSTOMER, bill, meterView } from "../test/fixtures";
import rolePermissions from "../test/rolePermissions.json";
import { Bills } from "./Bills";
import { Meters } from "./Meters";

afterEach(cleanup);

const actions: AdminActions = {
  submit: vi.fn(),
  findReceipt: vi.fn(),
  readMeterState: vi.fn(),
  refresh: vi.fn(),
  setOperationRunning: vi.fn()
};
const noop = () => undefined;
const only = (...granted: Permission[]) => (permission: Permission) => granted.includes(permission);

function snapshotOf(overrides: Partial<RegistrySnapshot> = {}): RegistrySnapshot {
  return { owner: CUSTOMER, tariffWeiPerWh: 100n, meters: [], bills: [], chainTimestamp: 1_700_000_000n, ...overrides };
}

async function openMeter(can: (permission: Permission) => boolean, view = meterView({ id: 1n })) {
  const user = userEvent.setup();
  render(
    <Meters
      actions={actions}
      can={can}
      disabled={false}
      loading={false}
      meters={[view]}
      onAssociate={noop}
      onClearTamper={noop}
      onCustomerChange={noop}
      onSetActive={noop}
      onSetFirmwareVersion={noop}
      snapshot={snapshotOf({ meters: [view] })}
    />
  );
  await user.click(screen.getByRole("button", { name: "Detalhes" }));
}

describe("telas escondem o que o perfil não pode fazer (a API continua sendo quem autoriza)", () => {
  it("sem a prop `can`, nada some: as telas continuam as mesmas de antes", async () => {
    await openMeter(() => true);
    expect(screen.getByRole("button", { name: "Cadastrar medidor" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Propor troca" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Corrigir versão" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Desativar medidor" })).toBeTruthy();
  });

  it("violação: sem `tamper.clear` o formulário de regularização não aparece", async () => {
    const tampered = meterView({ id: 1n, tamper: true });
    await openMeter(only(PERMISSIONS.metersRead), tampered);
    expect(screen.getByText("Violação registrada pelo medidor")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Regularizar após vistoria" })).toBeNull();
    expect(screen.getByText("A regularização é feita por gerente ou administrador.")).toBeTruthy();
    cleanup();

    await openMeter(only(PERMISSIONS.tamperClear), tampered);
    expect(screen.getByRole("button", { name: "Regularizar após vistoria" })).toBeTruthy();
  });

  it("troca de cliente em aviso: aplicar e cancelar exigem `customer.change`", async () => {
    const pending = meterView({ id: 1n, customerChange: { customer: CUSTOMER, proposedAt: 1n, effectiveAt: 2n } });
    await openMeter(only(PERMISSIONS.customerAssign), pending);
    expect(screen.getByText("Troca de cliente em aviso")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Aplicar troca" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancelar troca" })).toBeNull();
    cleanup();

    await openMeter(only(PERMISSIONS.customerChange), pending);
    expect(screen.getByRole("button", { name: "Aplicar troca" })).toBeTruthy();
  });

  it("associar o primeiro cliente usa `customer.assign`; trocar o cliente usa `customer.change`", async () => {
    await openMeter(only(PERMISSIONS.customerAssign), meterView({ id: 1n, customer: null }));
    expect(screen.getByRole("button", { name: "Associar" })).toBeTruthy();
    cleanup();

    await openMeter(only(PERMISSIONS.customerAssign), meterView({ id: 1n }));
    expect(screen.queryByRole("button", { name: "Propor troca" })).toBeNull();
    cleanup();

    await openMeter(only(PERMISSIONS.customerChange), meterView({ id: 1n }));
    expect(screen.getByRole("button", { name: "Propor troca" })).toBeTruthy();
  });

  it("ativar/desativar e versão do firmware têm permissão própria; desativar não promete corte de energia", async () => {
    await openMeter(only(PERMISSIONS.metersSetActive));
    expect(screen.getByRole("button", { name: "Desativar medidor" })).toBeTruthy();
    expect(screen.getByText(/não corta o fornecimento de energia/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Corrigir versão" })).toBeNull();
    cleanup();

    await openMeter(only(PERMISSIONS.metersSetFirmwareVersion));
    expect(screen.getByRole("button", { name: "Corrigir versão" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Desativar medidor" })).toBeNull();
  });

  it("sem nenhuma permissão de escrita, o detalhe do medidor é só leitura", async () => {
    await openMeter(only(PERMISSIONS.metersRead));
    expect(screen.getByText("Leituras (0)")).toBeTruthy();
    for (const name of ["Associar", "Propor troca", "Corrigir versão", "Desativar medidor", "Ativar medidor"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("cobranças: tarifa, geração e cancelamento dependem de `tariff.set`, `bills.create` e `bills.cancel`", () => {
    const rows = [bill(1n, 1n, 0n, 1n)];
    const view = (can: (permission: Permission) => boolean) => render(
      <Bills
        actions={actions}
        bills={rows}
        can={can}
        disabled={false}
        meters={[]}
        onCancelBill={noop}
        onCreateBill={noop}
        onSetTariff={noop}
        snapshot={snapshotOf({ bills: rows })}
        tariffWeiPerWh={100n}
      />
    );
    view(only(PERMISSIONS.billsRead));
    for (const name of ["Alterar tarifa", "Cobrança individual", "Gerar em lote", /Cancelar cobrança/]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    cleanup();

    view(only(PERMISSIONS.billsCreate));
    expect(screen.getByRole("button", { name: "Gerar em lote" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cobrança individual" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Alterar tarifa" })).toBeNull();
    cleanup();

    view(only(PERMISSIONS.billsCancel, PERMISSIONS.tariffSet));
    expect(screen.getByRole("button", { name: /Cancelar cobrança #1/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Alterar tarifa" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Gerar em lote" })).toBeNull();
  });

  it("dicas seguem o perfil: nenhuma explica uma ação que o perfil não tem", async () => {
    const tampered = meterView({ id: 1n, tamper: true });
    const asRole = (role: keyof typeof rolePermissions) => (permission: Permission) => (rolePermissions[role] as string[]).includes(permission);
    const tip = (label: string) => screen.queryAllByRole("button", { name: `Mais sobre: ${label}` });

    await openMeter(asRole("employee"), tampered);
    expect(tip("Contador acumulado")).toHaveLength(1);
    expect(tip("Versão do firmware")).toHaveLength(1); // só a do cadastro, sem o campo de correção
    expect(tip("Motivo da regularização")).toHaveLength(0);
    expect(tip("Nova carteira do cliente")).toHaveLength(0);
    cleanup();

    await openMeter(asRole("manager"), tampered);
    expect(tip("Versão do firmware")).toHaveLength(2);
    expect(tip("Motivo da regularização")).toHaveLength(1);
    expect(tip("Nova carteira do cliente")).toHaveLength(1);
  });
});
