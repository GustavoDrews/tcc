// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { firmware, meterView } from "../test/fixtures";
import { Devices } from "./Devices";
import { Meters } from "./Meters";
import type { AdminActions } from "../App";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const meters = [
  meterView({ id: 1n, firmware: firmware(10000n), runningFirmwareVersion: 10000n }),
  meterView({ id: 2n, firmware: firmware(10100n), runningFirmwareVersion: 10000n }),
  meterView({ id: 3n, firmware: null, customer: null, provisioned: false })
];
const ids = () => screen.getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0].textContent);

function captureCsv() {
  const blobs: Blob[] = [];
  Object.assign(URL, { createObjectURL: (blob: Blob) => { blobs.push(blob); return "blob:csv"; }, revokeObjectURL: () => undefined });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  return () => new Promise<string[]>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).trim().split("\r\n"));
    reader.readAsText(blobs.at(-1)!);
  });
}

describe("Dispositivos: filtros e exportação locais", () => {
  it("filtra firmware em execução diferente da vigente e ativação pendente", async () => {
    const user = userEvent.setup();
    render(<Devices meters={meters} />);
    await user.selectOptions(screen.getByLabelText("Em execução"), "different");
    expect(ids()).toEqual(["DEV-2"]);
    await user.click(screen.getByRole("button", { name: "Limpar filtros" }));
    await user.selectOptions(screen.getByLabelText("Ativação"), "waiting");
    expect(ids()).toEqual(["DEV-3"]);
    await user.selectOptions(screen.getByLabelText("Versão vigente"), "0");
    expect(ids()).toEqual(["DEV-3"]);
  });

  it("exporta as linhas filtradas com chave e versões", async () => {
    const user = userEvent.setup();
    const read = captureCsv();
    render(<Devices meters={meters} />);
    await user.selectOptions(screen.getByLabelText("Em execução"), "same");
    await user.click(screen.getByRole("button", { name: "Exportar para Excel" }));
    const lines = await read();
    expect(lines).toHaveLength(2);
    expect(lines[1].split(";").slice(0, 2)).toEqual(["1", "DEV-1"]);
    expect(lines[1]).toContain("v1.0.0");
  });
});

describe("Medidores: proposta de troca de cliente só após confirmação", () => {
  const actions: AdminActions = { submit: vi.fn(), findReceipt: vi.fn(), readMeterState: vi.fn(), refresh: vi.fn(), setOperationRunning: vi.fn() };
  const NEW = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";

  function renderMeters() {
    const onAssociate = vi.fn();
    render(<Meters actions={actions} disabled={false} loading={false} meters={meters} onAssociate={onAssociate} onCustomerChange={vi.fn()} onOpenFirmware={vi.fn()} onClearTamper={vi.fn()} onSetActive={vi.fn()} snapshot={null} />);
    return onAssociate;
  }

  async function openDetail(user: ReturnType<typeof userEvent.setup>, id: string) {
    const row = screen.getAllByRole("row").find((entry) => within(entry).queryByText(id))!;
    await user.click(within(row).getAllByRole("cell")[0]);
    const field = screen.getByLabelText(/Carteira do cliente/);
    await user.clear(field);
    await user.type(field, NEW);
    await user.click(screen.getByRole("button", { name: /^(Associar|Propor troca)$/ }));
  }

  it("com cliente atual: cancelar não grava; confirmar propõe uma única vez", async () => {
    const user = userEvent.setup();
    const onAssociate = renderMeters();
    await openDetail(user, "#1");
    expect(screen.getByText(/aviso público por 7 dias; ao valer, propostas pendentes de firmware e de período são canceladas/)).toBeTruthy();
    expect(onAssociate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onAssociate).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Propor troca" }));
    await user.click(screen.getByRole("button", { name: "Confirmar proposta" }));
    expect(onAssociate).toHaveBeenCalledTimes(1);
    expect(onAssociate).toHaveBeenCalledWith(1n, NEW);
  });

  it("sem cliente: associa direto, uma vez", async () => {
    const user = userEvent.setup();
    const onAssociate = renderMeters();
    await openDetail(user, "#3");
    expect(screen.queryByRole("button", { name: "Confirmar proposta" })).toBeNull();
    expect(onAssociate).toHaveBeenCalledTimes(1);
  });

  it("filtra medidores sem cliente", async () => {
    const user = userEvent.setup();
    renderMeters();
    await user.selectOptions(screen.getByLabelText("Cliente"), "without");
    expect(ids()).toEqual(["#3"]);
  });
});
