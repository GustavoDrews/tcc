// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { stringToHex } from "viem";
import type { Meter } from "@tcc/types/src/index";
import type { CustomerMeterView } from "../blockchain/registry";
import { pendingTransferCount, timeUntil } from "../transfer/transfer";
import { MyMeters } from "./MyMeters";

afterEach(cleanup);

const NOW = 1_800_000_000n;
const NEW_WALLET = "0x00000000000000000000000000000000000000Ab";

function view(id: bigint, overrides: Partial<CustomerMeterView> = {}): CustomerMeterView {
  return {
    meter: { id, deviceId: stringToHex(`DEMO-00${id}`, { size: 32 }), active: true, lastSequence: 0n, tamperDetected: false, firmwareVersion: 10400n } as Meter,
    readings: [],
    customerChange: { customer: "0x0000000000000000000000000000000000000000", proposedAt: 0n, effectiveAt: 0n },
    ...overrides
  };
}

function renderPage(meters: CustomerMeterView[], now = NOW) {
  const accepted: Array<[bigint, string]> = [];
  render(<MyMeters busy={false} meters={meters} now={now} onAcceptTransfer={(meterId, newCustomer) => accepted.push([meterId, newCustomer])} />);
  return accepted;
}

describe("Medidor (cliente)", () => {
  it("mostra a versão do software informada no cadastro, sem estado de atualização", () => {
    renderPage([view(1n)]);
    expect(screen.getByText("Versão do software")).toBeTruthy();
    expect(screen.getByText("v1.4.0")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mais sobre: Versão do software" }));
    expect(screen.getByRole("tooltip").textContent).toMatch(/informada pela distribuidora no cadastro/);
    expect(screen.queryByText(/Código do software/)).toBeNull();
    expect(screen.queryByText(/Envio de leituras/)).toBeNull();
    expect(screen.queryByText("Transferência do medidor para outra carteira")).toBeNull();
  });

  it("conta transferências pendentes e formata o prazo", () => {
    const transfer = view(4n, { customerChange: { customer: NEW_WALLET, proposedAt: NOW - 60n, effectiveAt: NOW + 2n * 86_400n } });
    expect(pendingTransferCount([transfer, view(1n)])).toBe(1);
    expect(timeUntil(NOW + 3n * 86_400n + 7_200n, NOW)).toBe("3 dias e 2 h");
    expect(timeUntil(NOW + 90n * 60n, NOW)).toBe("1 h e 30 min");
    expect(timeUntil(NOW, NOW)).toBe("prazo encerrado");
  });

  it("transferência do medidor: mostra a nova carteira e o prazo e pede confirmação antes de aceitar", async () => {
    const user = userEvent.setup();
    const accepted = renderPage([view(4n, { customerChange: { customer: NEW_WALLET, proposedAt: NOW - 60n, effectiveAt: NOW + 2n * 86_400n } })]);
    const card = screen.getByText("Transferência do medidor para outra carteira").closest(".update-card") as HTMLElement;
    expect(within(card).getByText(NEW_WALLET)).toBeTruthy();
    expect(within(card).getByText(/faltam 2 dias/)).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Recusar" })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Aceitar transferência agora" }));
    expect(accepted).toEqual([]);
    await user.click(within(card).getByRole("button", { name: "Confirmar transferência" }));
    expect(accepted).toEqual([[4n, NEW_WALLET]]);
  });
});
