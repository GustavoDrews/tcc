import { describe, expect, it } from "vitest";
import type { Bill, EnergyReading, Meter } from "@tcc/types/src/index";
import { stringToHex } from "viem";
import { billTampered, buildStatement } from "./statement";

const CUSTOMER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const network = { registryAddress: "0x5FbDB2315678afecb367f032d93F642f64180aa3" as const, chainId: 31337 };

function reading(energyWh: bigint, timestamp: bigint): EnergyReading {
  return { timestamp, voltageMv: 1n, currentMa: 1n, activePowerMw: 1n, energyWh, powerFactor: 1, sequence: timestamp, tamperDetected: false, dataHash: `0x${"cd".repeat(32)}` };
}

const meter = {
  meter: { id: 1n, deviceId: stringToHex("DEMO-001", { size: 32 }), active: true } as Meter,
  readings: [reading(10_000n, 100n), reading(10_130n, 200n), reading(10_400n, 300n)]
};

const bill: Bill = {
  id: 2n,
  meterId: 1n,
  customer: CUSTOMER,
  periodStart: 200n,
  periodEnd: 300n,
  startReadingIndex: 1n,
  endReadingIndex: 2n,
  consumptionWh: 270n,
  tariffWeiPerWh: 150n,
  amountWei: 40_500n,
  dueDate: 1_000n,
  paid: false,
  createdAt: 350n,
  paidAt: 0n,
  cancelled: false
};

describe("buildStatement", () => {
  it("reproduz os dados da cobrança existente e confere o consumo pelas leituras de borda", () => {
    const statement = buildStatement(bill, [meter], network, 500n);
    expect(statement).toMatchObject({
      billId: 2n,
      meterId: 1n,
      deviceId: meter.meter.deviceId,
      customer: CUSTOMER,
      periodStart: 200n,
      periodEnd: 300n,
      consumptionWh: 270n,
      tariffWeiPerWh: 150n,
      amountWei: 40_500n,
      dueDate: 1_000n,
      createdAt: 350n,
      state: "pending",
      paidAt: null,
      readingsConsistent: true,
      tamperDetected: false,
      registryAddress: network.registryAddress,
      chainId: 31337,
      issuedAt: 500n
    });
    expect(statement.startReading?.energyWh).toBe(10_130n);
    expect(statement.endReading?.energyWh).toBe(10_400n);
  });

  it("deriva paga e vencida sem alterar valores", () => {
    expect(buildStatement({ ...bill, paid: true, paidAt: 900n }, [meter], network, 5_000n)).toMatchObject({ state: "paid", paidAt: 900n, amountWei: 40_500n });
    expect(buildStatement(bill, [meter], network, 5_000n).state).toBe("overdue");
  });

  it("campos indisponíveis ficam nulos, sem inventar dados", () => {
    const statement = buildStatement(bill, [], network, 500n);
    expect(statement.deviceId).toBeNull();
    expect(statement.startReading).toBeNull();
    expect(statement.readingsConsistent).toBeNull();
    expect(statement.amountWei).toBe(40_500n);
  });

  it("marca violação pela leitura final do período", () => {
    const tampered = { ...meter, readings: [...meter.readings.slice(0, 2), { ...meter.readings[2], tamperDetected: true }] };
    expect(buildStatement(bill, [tampered], network, 500n).tamperDetected).toBe(true);
    expect(billTampered(bill, [tampered])).toBe(true);
    // Violação depois do período (só na leitura 2) não marca a cobrança que termina na leitura 1.
    expect(billTampered({ meterId: 1n, endReadingIndex: 1n }, [tampered])).toBe(false);
    expect(billTampered(bill, [])).toBe(false);
  });

  it("não modifica o objeto da cobrança", () => {
    const frozen = Object.freeze({ ...bill });
    expect(() => buildStatement(frozen, [meter], network, 500n)).not.toThrow();
    expect(frozen.amountWei).toBe(40_500n);
  });
});
