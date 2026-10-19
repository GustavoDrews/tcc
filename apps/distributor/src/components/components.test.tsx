// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import type { AdminActions } from "../App";
import type { RegistrySnapshot, RegistryWrite, WritePhase, WriteResult } from "../blockchain/registry";
import { Dashboard } from "../pages/Dashboard";
import { Meters } from "../pages/Meters";
import { CUSTOMER, HASH, bill, billCreatedLog, firmware, meterRegisteredLog, meterView, receipt, userRejection } from "../test/fixtures";
import { BatchBilling, parseDueDate } from "./BatchBilling";
import { MeterWizard } from "./MeterWizard";

afterEach(cleanup);

function snapshotWith(overrides: Partial<RegistrySnapshot> = {}): RegistrySnapshot {
  return {
    owner: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    tariffWeiPerWh: 100n,
    meters: [],
    bills: [],
    firmwareCatalog: { all: [firmware(1n), firmware(2n, false)], authorized: [firmware(1n)] },
    ...overrides
  };
}

function actionsWith(submitImpl?: (action: RegistryWrite) => Promise<WriteResult> | WriteResult) {
  const calls: RegistryWrite[] = [];
  const submit = vi.fn(async (action: RegistryWrite, onPhase: (phase: WritePhase) => void) => {
    calls.push(action);
    onPhase({ phase: "awaiting-wallet" });
    if (submitImpl) return submitImpl(action);
    const logs = action.functionName === "registerMeter" ? [meterRegisteredLog(4n)] : [];
    return { hash: HASH(calls.length), receipt: receipt(logs) };
  });
  const chain = { firmwareVersion: 0n, customer: null as Address | null };
  const actions: AdminActions = {
    submit,
    findReceipt: vi.fn(async () => null),
    readMeterState: vi.fn(async () => ({ ...chain })),
    refresh: vi.fn(async () => null),
    setOperationRunning: vi.fn()
  };
  return { actions, calls, submit, chain };
}

async function fillIdentification(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/ID do dispositivo/), "DEV-NEW");
  await user.type(screen.getByLabelText(/Identidade do dispositivo/), "identity-new");
  await user.click(screen.getByRole("button", { name: "Continuar" }));
}

describe("MeterWizard", () => {
  it("mostra erros junto aos campos obrigatórios e não avança", async () => {
    const user = userEvent.setup();
    render(<MeterWizard actions={actionsWith().actions} disabled={false} onClose={() => undefined} open resume={null} snapshot={snapshotWith()} />);
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    expect(screen.getByLabelText(/ID do dispositivo/).getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Informe o ID do dispositivo.")).toBeTruthy();
    expect(screen.getByText("Informe a identidade do dispositivo.")).toBeTruthy();
    expect(screen.getByRole("listitem", { current: "step" }).textContent).toContain("Identificação");
  });

  it("lista apenas firmware autorizado e exige seleção", async () => {
    const user = userEvent.setup();
    render(<MeterWizard actions={actionsWith().actions} disabled={false} onClose={() => undefined} open resume={null} snapshot={snapshotWith()} />);
    await fillIdentification(user);
    expect(screen.getByRole("radio", { name: /Versão 1/ })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: /Versão 2/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    expect(screen.getByRole("alert").textContent).toContain("Selecione a versão");
  });

  it("sem firmware autorizado bloqueia o cadastro com explicação", async () => {
    const user = userEvent.setup();
    const snapshot = snapshotWith({ firmwareCatalog: { all: [firmware(2n, false)], authorized: [] } });
    render(<MeterWizard actions={actionsWith().actions} disabled={false} onClose={() => undefined} open resume={null} snapshot={snapshot} />);
    await fillIdentification(user);
    expect(screen.getByText("Nenhuma versão de firmware autorizada")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Continuar" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("revisa e executa registro + firmware + cliente; clique duplo envia uma única vez", async () => {
    const user = userEvent.setup();
    const { actions, calls } = actionsWith();
    render(<MeterWizard actions={actions} disabled={false} onClose={() => undefined} open resume={null} snapshot={snapshotWith()} />);
    await fillIdentification(user);
    await user.click(screen.getByRole("radio", { name: /Versão 1/ }));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    await user.type(screen.getByLabelText(/Carteira do cliente/), CUSTOMER);
    await user.click(screen.getByRole("button", { name: "Continuar" }));

    expect(screen.getByText("Aprovações que serão solicitadas à carteira")).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(expect.arrayContaining([
      "Registrar medidor (registerMeter)", "Atribuir firmware (setMeterFirmware)", "Associar cliente (setMeterCustomer)"
    ]));
    const confirm = screen.getByRole("button", { name: "Confirmar e enviar" });
    await user.dblClick(confirm);

    await screen.findByText("Medidor #4 registrado e configurado");
    expect(calls.map((call) => call.functionName)).toEqual(["registerMeter", "setMeterFirmware", "setMeterCustomer"]);
    expect(calls[1].args).toEqual([4n, 1n]);
    // Mesmo configurado, o texto deixa claro que só fica operacional após o enrollment.
    expect(screen.getByText(/passa a operacional depois que o dispositivo for ativado/)).toBeTruthy();
    expect(actions.setOperationRunning).toHaveBeenCalledWith(true);
    expect(actions.setOperationRunning).toHaveBeenLastCalledWith(false);
  });

  it("falha no firmware: medidor pendente de configuração, dados preservados e retomada sem novo registro", async () => {
    const user = userEvent.setup();
    let rejectFirmware = true;
    const { actions, calls } = actionsWith((action) => {
      if (action.functionName === "setMeterFirmware" && rejectFirmware) {
        rejectFirmware = false;
        throw userRejection();
      }
      return { hash: HASH(9), receipt: receipt(action.functionName === "registerMeter" ? [meterRegisteredLog(4n)] : []) };
    });
    render(<MeterWizard actions={actions} disabled={false} onClose={() => undefined} open resume={null} snapshot={snapshotWith()} />);
    await fillIdentification(user);
    await user.click(screen.getByRole("radio", { name: /Versão 1/ }));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    await user.click(screen.getByRole("button", { name: "Confirmar e enviar" }));

    await screen.findByText("Medidor #4 registrado, pendente de configuração");
    expect(screen.getByText("Operação recusada na carteira.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await screen.findByText("Medidor #4 registrado e configurado");
    expect(calls.map((call) => call.functionName)).toEqual(["registerMeter", "setMeterFirmware", "setMeterFirmware"]);
  });

  it("modo Concluir configuração não pede registro", async () => {
    const user = userEvent.setup();
    const { actions, calls } = actionsWith();
    const pending = meterView({ id: 7n, firmware: null, provisioned: false });
    render(<MeterWizard actions={actions} disabled={false} onClose={() => undefined} open resume={pending} snapshot={snapshotWith({ meters: [pending] })} />);
    expect(screen.queryByLabelText(/ID do dispositivo/)).toBeNull();
    await user.click(screen.getByRole("radio", { name: /Versão 1/ }));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    await user.clear(screen.getByLabelText(/Carteira do cliente/));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    await user.click(screen.getByRole("button", { name: "Confirmar e enviar" }));
    await screen.findByText("Medidor #7 registrado e configurado");
    expect(calls).toEqual([{ functionName: "setMeterFirmware", args: [7n, 1n] }]);
  });
});

describe("status operacional nas telas", () => {
  it("medidor sem firmware aparece como pendente e com ação Concluir configuração, nunca operacional", () => {
    const meters = [meterView({ id: 1n }), meterView({ id: 2n, firmware: null }), meterView({ id: 3n, provisioned: false })];
    render(
      <Meters
        actions={actionsWith().actions}
        disabled={false}
        loading={false}
        meters={meters}
        onAssociate={() => undefined}
        onSetActive={() => undefined}
        snapshot={snapshotWith({ meters })}
      />
    );
    const rows = screen.getAllByRole("row").slice(1);
    expect(within(rows[0]).getByText("Operacional")).toBeTruthy();
    expect(within(rows[1]).getByText("Pendente de configuração")).toBeTruthy();
    expect(within(rows[1]).queryByText("Operacional")).toBeNull();
    expect(within(rows[1]).getByRole("button", { name: "Concluir configuração" })).toBeTruthy();
    expect(within(rows[2]).getByText("Aguardando ativação")).toBeTruthy();
  });

  it("dashboard conta apenas medidores realmente operacionais", () => {
    const meters = [meterView({ id: 1n }), meterView({ id: 2n, firmware: null }), meterView({ id: 3n, firmware: firmware(1n, false) })];
    render(<Dashboard bills={[]} loading={false} meters={meters} onNavigate={() => undefined} snapshot={snapshotWith({ meters })} />);
    expect(screen.getByText("1 de 3")).toBeTruthy();
    expect(screen.getByText(/Sem firmware autorizado, o medidor não aceita novas leituras/)).toBeTruthy();
    expect(screen.getByText(/A versão atribuída foi revogada/)).toBeTruthy();
  });
});

describe("BatchBilling", () => {
  const meters = [
    meterView({ id: 1n, energies: [100n, 200n] }),
    meterView({ id: 2n, energies: [100n, 300n] }),
    meterView({ id: 3n, energies: [100n, 150n], customer: null }),
    meterView({ id: 4n, energies: [100n, 180n] })
  ];
  const snapshot = snapshotWith({ meters, bills: [bill(1n, 4n, 0n, 1n)] });

  it("valida vencimento futuro", () => {
    expect(parseDueDate("", 0).error).toContain("Informe");
    expect(parseDueDate("2020-01-01T00:00", Date.now()).error).toContain("data futura");
    expect(parseDueDate("2999-01-01T00:00", Date.now()).dueDate).toBeTypeOf("bigint");
  });

  it("seleciona elegíveis, revisa, processa com resultado individual e repete só o recuperável", async () => {
    const user = userEvent.setup();
    let rejectMeter2 = true;
    const { actions, calls } = actionsWith((action) => {
      const meterId = action.args[0] as bigint;
      if (meterId === 2n && rejectMeter2) {
        rejectMeter2 = false;
        throw userRejection();
      }
      return { hash: HASH(Number(meterId)), receipt: receipt([billCreatedLog(10n + meterId, meterId)]) };
    });
    actions.refresh = vi.fn(async () => snapshot);
    render(<BatchBilling actions={actions} disabled={false} onClose={() => undefined} open snapshot={snapshot} />);

    expect(screen.getByText("0 selecionado(s) de 2 elegível(is)")).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "Selecionar medidor 3" }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Selecionar medidor 4" }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("Sem cliente associado")).toBeTruthy();

    await user.click(screen.getByRole("checkbox", { name: "Selecionar todos os itens elegíveis filtrados" }));
    expect(screen.getByText("2 selecionado(s) de 2 elegível(is)")).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: "Selecionar medidor 1" }));
    expect(screen.getByText("1 selecionado(s) de 2 elegível(is)")).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: "Selecionar medidor 1" }));

    await user.click(screen.getByRole("button", { name: /Revisar 2/ }));
    expect(screen.getByText("Total estimado")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Confirmar e gerar 2 cobrança(s)" }));

    await screen.findByText("Criada #11");
    await screen.findByText("Falha recuperável");
    expect(calls.map((call) => call.args[0])).toEqual([1n, 2n]);

    await user.click(screen.getByRole("button", { name: "Repetir 1 recuperável(is)" }));
    await screen.findByText("Criada #12");
    expect(calls.map((call) => call.args[0])).toEqual([1n, 2n, 2n]);
    await waitFor(() => expect(screen.queryByRole("button", { name: /Repetir/ })).toBeNull());
  });
});
