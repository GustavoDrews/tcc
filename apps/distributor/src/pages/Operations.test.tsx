// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HASH } from "../test/fixtures";
import { renderAs } from "../test/renderAs";
import { Operations } from "./Operations";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const operation = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: "create_bill",
  state: "confirmed",
  requestedBy: "00000000-0000-0000-0000-000000000003",
  requestedByUsername: "maria",
  params: { meterId: 4, startReadingIndex: 0, endReadingIndex: 2, dueDate: 1_900_000_000 },
  signerAddress: null,
  nonce: 3,
  txHash: HASH(0xab),
  blockNumber: 12,
  result: { billId: 9 },
  errorCode: null,
  errorMessage: null,
  createdAt: "2026-10-29T12:00:00Z",
  updatedAt: "2026-10-29T12:00:00Z",
  confirmedAt: "2026-10-29T12:00:02Z",
  ...extra
});

// As opções dos filtros repetem os textos das linhas: as consultas valem só dentro da tabela.
const table = async () => within(await screen.findByRole("table"));

describe("página de operações", () => {
  it("mostra quem pediu, o que foi feito e a transação; o gerente vê as de todos", async () => {
    renderAs("manager", <Operations />, { "GET /v1/operations": { json: [operation("a")] } });
    const rows = await table();
    expect(await rows.findByText("maria")).toBeTruthy();
    expect(rows.getByText("Cobrança criada")).toBeTruthy();
    expect(rows.getByText("Solicitante")).toBeTruthy();
    expect(rows.getByText(/medidor #4, leituras 0 a 2 → cobrança #9/)).toBeTruthy();
    expect(rows.getByText("Confirmada")).toBeTruthy();
    expect(rows.getByTitle(HASH(0xab))).toBeTruthy();
  });

  it("o funcionário só vê as próprias operações, sem a coluna de solicitante", async () => {
    renderAs("employee", <Operations />, { "GET /v1/operations": { json: [operation("a")] } });
    const rows = await table();
    expect(await rows.findByText("Cobrança criada")).toBeTruthy();
    expect(rows.queryByText("Solicitante")).toBeNull();
    expect(screen.getByText(/As operações que você pediu/)).toBeTruthy();
  });

  it("operação que falhou mostra o motivo", async () => {
    renderAs("manager", <Operations />, {
      "GET /v1/operations": { json: [operation("f", { state: "failed", txHash: null, result: null, errorCode: "simulation_reverted", errorMessage: "Este período de leituras já foi cobrado." })] }
    });
    const rows = await table();
    expect(await rows.findByText("Falhou")).toBeTruthy();
    expect(rows.getByText("Este período de leituras já foi cobrado.")).toBeTruthy();
  });

  it("resultado desconhecido pode ser conferido na rede, sem reenviar nada", async () => {
    const user = userEvent.setup();
    const fake = renderAs("manager", <Operations />, {
      "GET /v1/operations": { json: [operation("u", { state: "unknown", result: null })] },
      "GET /v1/operations/u": { json: operation("u") }
    });
    const rows = await table();
    await rows.findByText("Resultado desconhecido");
    await user.click(rows.getByRole("button", { name: "Conferir na rede" }));
    expect(await rows.findByText("Confirmada")).toBeTruthy();
    expect(rows.queryByRole("button", { name: "Conferir na rede" })).toBeNull();
    expect(fake.calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });

  it("filtro de estado e de operação é enviado à API", async () => {
    const user = userEvent.setup();
    const fake = renderAs("manager", <Operations />, { "GET /v1/operations": { json: [] } });
    await screen.findByText("Nenhuma operação com este filtro");
    await user.selectOptions(screen.getByLabelText("Estado"), "failed");
    await user.selectOptions(screen.getByLabelText("Operação"), "cancel_bill");
    await waitFor(() => {
      const last = fake.callsTo("GET", "/v1/operations").at(-1)!;
      expect(last.search.get("state")).toBe("failed");
      expect(last.search.get("kind")).toBe("cancel_bill");
    });
  });
});
