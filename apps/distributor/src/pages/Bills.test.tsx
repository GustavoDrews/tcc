// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import type { AdminActions } from "../App";
import type { RegistrySnapshot } from "../blockchain/registry";
import { CUSTOMER, bill, firmware } from "../test/fixtures";
import { Bills } from "./Bills";

const OTHER: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const DAY = 86_400n;
const now = BigInt(Math.floor(Date.now() / 1000));

// Captura o CSV que seria baixado (Blob → texto), sem tocar em rede nem contrato.
function captureCsv() {
  const blobs: Blob[] = [];
  Object.assign(URL, { createObjectURL: (blob: Blob) => { blobs.push(blob); return "blob:csv"; }, revokeObjectURL: () => undefined });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  // O Blob do jsdom não tem .text(): lê com FileReader.
  const text = (blob: Blob) => new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsText(blob);
  });
  return async () => (await text(blobs.at(-1)!)).replace(/^\uFEFF/, "").trim().split("\r\n");
}

const bills = [
  { ...bill(1n, 1n, 0n, 1n, true), paidAt: now - DAY },
  { ...bill(2n, 2n, 0n, 1n), customer: OTHER, amountWei: 12_345_678_901_234_567n, dueDate: now + 3n * DAY },
  { ...bill(3n, 2n, 1n, 2n), customer: OTHER, amountWei: 20_000n, dueDate: now + 20n * DAY },
  { ...bill(4n, 1n, 1n, 2n), dueDate: now - DAY }
];

function renderBills() {
  const actions: AdminActions = {
    submit: vi.fn(), findReceipt: vi.fn(), readMeterState: vi.fn(), refresh: vi.fn(), setOperationRunning: vi.fn()
  };
  const onCreateBill = vi.fn();
  const onSetTariff = vi.fn();
  const snapshot: RegistrySnapshot = {
    owner: CUSTOMER, tariffWeiPerWh: 100n, meters: [], bills,
    firmwareCatalog: { all: [firmware(1n)], authorized: [firmware(1n)] }, chainTimestamp: now
  };
  render(<Bills actions={actions} bills={bills} disabled={false} meters={[]} onCreateBill={onCreateBill} onSetTariff={onSetTariff} snapshot={snapshot} tariffWeiPerWh={100n} />);
  // Filtrar e exportar nunca escrevem nem consultam o contrato.
  const noChainCalls = () => {
    for (const fn of [actions.submit, actions.findReceipt, actions.readMeterState, actions.refresh, onCreateBill, onSetTariff]) expect(fn).not.toHaveBeenCalled();
  };
  return { noChainCalls };
}

const ids = () => screen.getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0].textContent);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Cobranças (distribuidora): filtros e exportação locais", () => {
  it("combina medidor, status e vencimento; limpa filtros e mostra totais do recorte", async () => {
    const user = userEvent.setup();
    const { noChainCalls } = renderBills();
    expect(ids()).toEqual(["#4", "#3", "#2", "#1"]);

    await user.selectOptions(screen.getByLabelText("Medidor"), "2");
    expect(ids()).toEqual(["#3", "#2"]);
    expect(screen.getByText("2 de 4")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Vencimento"), "7");
    expect(ids()).toEqual(["#2"]);
    expect(document.querySelector(".ui-table-summary")?.textContent).toContain("1 cobrança(s)");

    await user.click(screen.getByRole("button", { name: "Limpar filtros" }));
    expect(ids()).toHaveLength(4);
    await user.selectOptions(screen.getByLabelText("Status"), "overdue");
    expect(ids()).toEqual(["#4"]);
    await user.selectOptions(screen.getByLabelText("Cliente"), OTHER.toLowerCase());
    expect(screen.getByText("Nenhum resultado para a busca ou filtro atual.")).toBeTruthy();
    noChainCalls();
  });

  it("exporta só as linhas filtradas, com valor exato em wei e ETH decimal com vírgula", async () => {
    const user = userEvent.setup();
    const read = captureCsv();
    const { noChainCalls } = renderBills();
    await user.selectOptions(screen.getByLabelText("Cliente"), OTHER.toLowerCase());
    await user.click(screen.getByRole("button", { name: "Exportar para Excel" }));
    const lines = await read();
    expect(lines[0]).toBe("Cobrança;Medidor;Cliente;Referência;Início do período;Fim do período;Consumo (kWh);Tarifa (wei/Wh);Valor (ETH);Valor (wei);Vencimento;Status;Pago em");
    expect(lines).toHaveLength(3);
    expect(lines.map((line) => line.split(";")[0])).toEqual(["Cobrança", "3", "2"]);
    const row2 = lines[2].split(";");
    expect(row2[2]).toBe(OTHER);
    expect(row2[6]).toBe("0,1");
    expect(row2[8]).toBe("0,012345678901234567");
    expect(row2[9]).toBe("12345678901234567");
    noChainCalls();
  });

  it("o diálogo de tarifa só abre e fecha sem escrever", async () => {
    const user = userEvent.setup();
    const { noChainCalls } = renderBills();
    await user.click(screen.getByRole("button", { name: "Alterar tarifa" }));
    await user.click(screen.getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    noChainCalls();
  });
});
