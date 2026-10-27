// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { stringToHex } from "viem";
import type { Firmware, Meter } from "@tcc/types/src/index";
import type { CustomerMeterView, MeterDecision, UpdateEvent } from "../blockchain/registry";
import { pendingDecisionCount, timeUntil } from "../updates/updates";
import { Updates } from "./Updates";

afterEach(cleanup);

const NOW = 1_800_000_000n;
const fw = (version: bigint, securityVersion: bigint, description: string): Firmware =>
  ({ version, firmwareHash: `0x${"ab".repeat(32)}`, securityVersion, registeredAt: 1n, authorized: true, description });

function view(id: bigint, overrides: Partial<CustomerMeterView> = {}): CustomerMeterView {
  return {
    meter: { id, deviceId: stringToHex(`DEMO-00${id}`, { size: 32 }), firmwareVersion: 10000n } as Meter,
    readings: [],
    firmware: fw(10000n, 1n, "Versão inicial."),
    runningFirmwareVersion: 10000n,
    runningFirmwareHash: `0x${"00".repeat(32)}`,
    runningFirmwareDivergent: false,
    runningFirmware: null,
    reportIntervalSeconds: 0n,
    firmwareProposal: { version: 0n, proposedAt: 0n, enforceableAt: 0n },
    proposedFirmware: null,
    intervalProposal: { intervalSeconds: 0n, proposedAt: 0n, exists: false },
    customerChange: { customer: "0x0000000000000000000000000000000000000000", proposedAt: 0n, effectiveAt: 0n },
    ...overrides
  };
}

const ordinary = view(1n, {
  firmwareProposal: { version: 10100n, proposedAt: NOW - 60n, enforceableAt: 0n },
  proposedFirmware: fw(10100n, 1n, "Leituras mais estáveis em quedas de Wi-Fi."),
  intervalProposal: { intervalSeconds: 43_200n, proposedAt: NOW - 60n, exists: true }
});
const security = view(2n, {
  firmwareProposal: { version: 10200n, proposedAt: NOW - 60n, enforceableAt: NOW + 3n * 86_400n },
  proposedFirmware: fw(10200n, 2n, "Correção de segurança na conexão.")
});
const history: UpdateEvent[] = [{ kind: "rejected", timestamp: NOW - 500n, hash: `0x${"11".repeat(32)}`, value: 10050n, security: false }];

function renderPage(meters: CustomerMeterView[], now = NOW) {
  const decisions: Array<[MeterDecision, bigint, bigint | string]> = [];
  render(<Updates busy={false} loadHistory={async () => history} meters={meters} now={now} onDecide={(decision, meterId, proposed) => decisions.push([decision, meterId, proposed])} />);
  return decisions;
}

describe("Atualizações (cliente)", () => {
  it("conta decisões pendentes e formata o prazo", () => {
    expect(pendingDecisionCount([ordinary, security, view(3n)])).toBe(3);
    expect(timeUntil(NOW + 3n * 86_400n + 7_200n, NOW)).toBe("3 dia(s) e 2 h");
    expect(timeUntil(NOW + 90n * 60n, NOW)).toBe("1 h e 30 min");
    expect(timeUntil(NOW, NOW)).toBe("prazo encerrado");
  });

  it("proposta comum: mostra notas, pede confirmação e permite aprovar ou recusar", async () => {
    const user = userEvent.setup();
    const decisions = renderPage([ordinary]);
    expect(screen.getByText("Leituras mais estáveis em quedas de Wi-Fi.")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Você recusou a versão v1.0.50")).toBeTruthy());

    const card = screen.getByText("Nova versão v1.1.0").closest(".update-card") as HTMLElement;
    await user.click(within(card).getByRole("button", { name: "Recusar" }));
    expect(decisions).toEqual([]);
    await user.click(within(card).getByRole("button", { name: "Confirmar recusa" }));
    expect(decisions).toEqual([["rejectMeterFirmware", 1n, 10100n]]);

    const interval = screen.getByText("Nova frequência de envio de leituras").closest(".update-card") as HTMLElement;
    expect(within(interval).getByText("A cada 12 h")).toBeTruthy();
    await user.click(within(interval).getByRole("button", { name: "Aprovar frequência" }));
    await user.click(within(interval).getByRole("button", { name: "Confirmar aprovação" }));
    expect(decisions[1]).toEqual(["approveMeterReportInterval", 1n, 43_200n]);
  });

  it("atualização de segurança: não oferece recusa e mostra o prazo do aviso", async () => {
    const user = userEvent.setup();
    const decisions = renderPage([security]);
    const card = screen.getByText("Nova versão v1.2.0").closest(".update-card") as HTMLElement;
    expect(within(card).getByText("Atualização de segurança")).toBeTruthy();
    expect(within(card).getByText(/faltam 3 dia\(s\)/)).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Recusar" })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Aprovar atualização" }));
    await user.click(within(card).getByRole("button", { name: "Confirmar aprovação" }));
    expect(decisions).toEqual([["approveMeterFirmware", 2n, 10200n]]);
  });

  it("versão vigente suspensa: a substituta aparece como obrigatória, sem recusa", () => {
    const suspended = view(5n, {
      firmware: { ...fw(10000n, 1n, "Versão inicial."), authorized: false },
      firmwareProposal: { version: 10001n, proposedAt: NOW - 60n, enforceableAt: NOW + 7n * 86_400n },
      proposedFirmware: fw(10001n, 1n, "Corrige a versão suspensa.")
    });
    renderPage([suspended]);
    const card = screen.getByText("Nova versão v1.0.1").closest(".update-card") as HTMLElement;
    expect(within(card).getByText("Substitui versão suspensa")).toBeTruthy();
    expect(within(card).getByText(/foi suspensa pela distribuidora/)).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Recusar" })).toBeNull();
  });

  it("após o aviso, oferece aplicar a atualização de segurança", async () => {
    const user = userEvent.setup();
    const decisions = renderPage([security], NOW + 4n * 86_400n);
    await user.click(screen.getByRole("button", { name: "Aplicar agora" }));
    await user.click(screen.getByRole("button", { name: "Confirmar aprovação" }));
    expect(decisions).toEqual([["enforceMeterFirmware", 2n, 10200n]]);
  });

  it("transferência do medidor: mostra a nova carteira e o prazo, conta como pendência e permite aceitar", async () => {
    const user = userEvent.setup();
    const transfer = view(4n, { customerChange: { customer: "0x00000000000000000000000000000000000000Ab", proposedAt: NOW - 60n, effectiveAt: NOW + 2n * 86_400n } });
    expect(pendingDecisionCount([transfer])).toBe(1);
    const decisions = renderPage([transfer]);
    const card = screen.getByText("Transferência do medidor para outra carteira").closest(".update-card") as HTMLElement;
    expect(within(card).getByText("0x00000000000000000000000000000000000000Ab")).toBeTruthy();
    expect(within(card).getByText(/faltam 2 dia\(s\)/)).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Recusar" })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Aceitar transferência agora" }));
    await user.click(within(card).getByRole("button", { name: "Confirmar aprovação" }));
    expect(decisions).toEqual([["acceptMeterCustomerChange", 4n, "0x00000000000000000000000000000000000000Ab"]]);
  });

  it("sem proposta: informa que não há pendências", () => {
    renderPage([view(3n)]);
    expect(screen.getByText("Nenhuma pendência")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Aprovar/ })).toBeNull();
  });
});
