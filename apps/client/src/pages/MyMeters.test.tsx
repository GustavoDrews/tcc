// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { stringToHex, type Hex } from "viem";
import type { Firmware, Meter } from "@tcc/types/src/index";
import type { CustomerMeterView } from "../blockchain/registry";
import { MyMeters, runningCodeStatus } from "./MyMeters";

afterEach(cleanup);

const PUBLISHED = `0x${"a1".repeat(32)}` as Hex;
const MEASURED = `0x${"b2".repeat(32)}` as Hex;
const ZERO = `0x${"00".repeat(32)}` as Hex;
const firmware: Firmware = { version: 10000n, firmwareHash: PUBLISHED, securityVersion: 1n, registeredAt: 1n, authorized: true, description: "" };

function view(id: bigint, overrides: Partial<CustomerMeterView> = {}): CustomerMeterView {
  return {
    meter: { id, deviceId: stringToHex(`DEMO-00${id}`, { size: 32 }), active: true, lastSequence: 0n, tamperDetected: false, firmwareVersion: 10000n } as Meter,
    readings: [],
    firmware,
    runningFirmwareVersion: 10000n,
    runningFirmwareHash: PUBLISHED,
    runningFirmwareDivergent: false,
    runningFirmware: firmware,
    reportIntervalSeconds: 0n,
    firmwareProposal: { version: 0n, proposedAt: 0n, enforceableAt: 0n },
    proposedFirmware: null,
    intervalProposal: { intervalSeconds: 0n, proposedAt: 0n, exists: false },
    customerChange: { customer: "0x0000000000000000000000000000000000000000", proposedAt: 0n, effectiveAt: 0n },
    ...overrides
  };
}

const section = (id: bigint) => screen.getByRole("heading", { name: new RegExp(`Medidor #${id}`) }).closest("section")!;

describe("código do software em execução", () => {
  it("classifica pelo resultado do contrato", () => {
    expect(runningCodeStatus(view(1n))).toBe("match");
    expect(runningCodeStatus(view(1n, { runningFirmwareHash: MEASURED, runningFirmwareDivergent: true }))).toBe("divergent");
    expect(runningCodeStatus(view(1n, { runningFirmwareHash: ZERO }))).toBe("not-informed");
    expect(runningCodeStatus(view(1n, { runningFirmwareVersion: 0n, runningFirmwareHash: ZERO, runningFirmware: null }))).toBe("not-reported");
  });

  it("mostra confere, diferente (com aviso de leituras recusadas) e não informado", () => {
    render(<MyMeters meters={[
      view(1n),
      view(2n, { runningFirmwareHash: MEASURED, runningFirmwareDivergent: true }),
      view(3n, { runningFirmwareHash: ZERO })
    ]} />);

    const match = within(section(1n));
    expect(match.getByText("Confere com o publicado")).toBeTruthy();
    expect(match.getAllByTitle(PUBLISHED)).toHaveLength(2); // medido e publicado são o mesmo código
    expect(match.queryByText("Software do medidor diferente do publicado")).toBeNull();

    const divergent = within(section(2n));
    expect(divergent.getByText("Diferente do publicado")).toBeTruthy();
    expect(divergent.getByText("Software do medidor diferente do publicado")).toBeTruthy();
    expect(divergent.getByText(/recusa as leituras/)).toBeTruthy();
    expect(divergent.getByTitle(MEASURED)).toBeTruthy();
    expect(divergent.getByTitle(PUBLISHED)).toBeTruthy();

    const notInformed = within(section(3n));
    expect(notInformed.getByText("Não informado pelo medidor")).toBeTruthy();
    expect(notInformed.queryByTitle(ZERO)).toBeNull();
  });
});
