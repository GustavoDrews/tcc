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
// Cancelada com o mesmo período de #4 já refaturado: fica no histórico, fora de pendências e totais.
const withCancelled = [...bills, { ...bill(5n, 1n, 1n, 2n, false, true), amountWei: 99_000n, dueDate: now + DAY }];

function renderBills(rows = bills, onCancelBill = vi.fn()) {
  const actions: AdminActions = {
    submit: vi.fn(), findReceipt: vi.fn(), readMeterState: vi.fn(), refresh: vi.fn(), setOperationRunning: vi.fn()
  };
  const onCreateBill = vi.fn();
  const onSetTariff = vi.fn();
  const snapshot: RegistrySnapshot = {
    owner: CUSTOMER, tariffWeiPerWh: 100n, meters: [], bills: rows,
    firmwareCatalog: { all: [firmware(1n)], authorized: [firmware(1n)] }, chainTimestamp: now
  };
  render(<Bills actions={actions} bills={rows} disabled={false} meters={[]} onCreateBill={onCreateBill} onCancelBill={onCancelBill} onSetTariff={onSetTariff} snapshot={snapshot} tariffWeiPerWh={100n} />);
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

describe("Cobranças (distribuidora): cancelamento", () => {
  const row = (id: string) => screen.getAllByRole("row").find((entry) => within(entry).queryAllByRole("cell")[0]?.textContent === id)!;

  it("só cobranças em aberto (inclusive vencidas) oferecem cancelar; cancelada aparece como Cancelada", () => {
    renderBills(withCancelled);
    expect(within(row("#1")).queryByRole("button", { name: /Cancelar cobrança/ })).toBeNull(); // paga
    expect(within(row("#5")).queryByRole("button", { name: /Cancelar cobrança/ })).toBeNull(); // já cancelada
    expect(within(row("#5")).getByText("Cancelada")).toBeTruthy();
    for (const id of ["#2", "#3", "#4"]) expect(within(row(id)).getByRole("button", { name: `Cancelar cobrança ${id}` })).toBeTruthy();
  });

  it("canceladas ficam fora dos totais e dos filtros de pendência, mas no filtro próprio", async () => {
    const user = userEvent.setup();
    const { noChainCalls } = renderBills(withCancelled);
    const summary = () => document.querySelector(".ui-table-summary")?.textContent ?? "";
    // Total válido = 10.000 (#1) + 12.345.678.901.234.567 (#2) + 20.000 (#3) + 10.000 (#4); #5 (99.000) fora.
    expect(summary()).toContain("5 cobrança(s)");
    expect(summary()).toContain("1 cancelada(s), fora dos totais");
    expect(summary()).toContain("(3)");
    await user.selectOptions(screen.getByLabelText("Status"), "pending");
    expect(ids()).toEqual(["#3", "#2"]);
    await user.selectOptions(screen.getByLabelText("Status"), "cancelled");
    expect(ids()).toEqual(["#5"]);
    await user.click(screen.getByRole("button", { name: "Limpar filtros" }));
    await user.selectOptions(screen.getByLabelText("Vencimento"), "7");
    expect(ids()).toEqual(["#2"]); // #5 vence amanhã, mas não é pendência
    noChainCalls();
  });

  it("exige motivo, mostra os dados e o aviso de que não há reembolso, e envia id + motivo", async () => {
    const user = userEvent.setup();
    const onCancelBill = vi.fn();
    renderBills(bills, onCancelBill);
    await user.click(screen.getByRole("button", { name: "Cancelar cobrança #3" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Cancelar cobrança #3")).toBeTruthy();
    expect(within(dialog).getByText(OTHER)).toBeTruthy();
    expect(within(dialog).getByText(/leituras 1 a 2/)).toBeTruthy();
    expect(within(dialog).getByText("Ação administrativa, sem reembolso")).toBeTruthy();
    const confirm = within(dialog).getByRole("button", { name: "Confirmar cancelamento" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await user.type(within(dialog).getByLabelText(/Motivo/), "   ");
    expect(confirm.disabled).toBe(true);
    await user.clear(within(dialog).getByLabelText(/Motivo/));
    await user.type(within(dialog).getByLabelText(/Motivo/), "  Tarifa errada  ");
    await user.click(confirm);
    expect(onCancelBill).toHaveBeenCalledWith(3n, "Tarifa errada");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("Voltar fecha sem enviar", async () => {
    const user = userEvent.setup();
    const onCancelBill = vi.fn();
    renderBills(bills, onCancelBill);
    await user.click(screen.getByRole("button", { name: "Cancelar cobrança #2" }));
    await user.type(screen.getByLabelText(/Motivo/), "engano");
    await user.click(screen.getByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onCancelBill).not.toHaveBeenCalled();
  });
});
