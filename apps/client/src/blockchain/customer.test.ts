import { describe, expect, it } from "vitest";
import type { Bill, EnergyReading } from "@tcc/types/src/index";
import {
  canOfferPayment,
  consumptionSegments,
  selectBillsForCustomer,
  selectMeterIdsForCustomer,
  summarizeBills,
  totalConsumptionWh
} from "./customer";
import { formatEth, formatWei } from "@tcc/ui";

const A = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;
const B = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;
const OWNER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;

function reading(energyWh: bigint, sequence: bigint): EnergyReading {
  return {
    timestamp: 1000n + sequence, voltageMv: 1n, currentMa: 1n, activePowerMw: 1n,
    energyWh, powerFactor: 900, sequence, tamperDetected: false, dataHash: `0x${"00".repeat(32)}`
  };
}

function bill(id: bigint, customer: `0x${string}`, amountWei: bigint, paid = false, cancelled = false): Bill {
  return {
    id, meterId: 1n, customer, periodStart: 0n, periodEnd: 1n, startReadingIndex: 0n, endReadingIndex: 1n,
    consumptionWh: 10n, tariffWeiPerWh: amountWei / 10n, amountWei, dueDate: 9n, paid, createdAt: 1n, paidAt: paid ? 2n : 0n, cancelled
  };
}

describe("contexto do cliente", () => {
  it("filtra medidores e faturas pela carteira conectada, sem diferenciar maiúsculas", () => {
    const assignments = [{ meterId: 1n, customer: A }, { meterId: 2n, customer: B }];
    expect(selectMeterIdsForCustomer(assignments, A)).toEqual([1n]);
    expect(selectMeterIdsForCustomer(assignments, OWNER)).toEqual([]);
    const bills = [bill(1n, A, 100n), bill(2n, B, 200n)];
    expect(selectBillsForCustomer(bills, A.toLowerCase() as `0x${string}`).map((b) => b.id)).toEqual([1n]);
    expect(selectBillsForCustomer(bills, OWNER)).toEqual([]);
  });

  it("calcula o consumo entre leituras e sinaliza contador decrescente", () => {
    const segments = consumptionSegments([reading(100n, 1n), reading(230n, 2n), reading(500n, 3n)]);
    expect(segments.map((s) => s.consumptionWh)).toEqual([130n, 270n]);
    expect(totalConsumptionWh(segments)).toBe(400n);
    const reset = consumptionSegments([reading(500n, 1n), reading(20n, 2n)]);
    expect(reset[0].consumptionWh).toBeNull();
    expect(totalConsumptionWh(reset)).toBe(0n);
    expect(consumptionSegments([reading(1n, 1n)])).toEqual([]);
  });

  it("resume faturas com totais bigint e formata wei/ETH sem perda de precisão", () => {
    const summary = summarizeBills([bill(1n, A, 13000n), bill(2n, A, 40500n), bill(3n, A, 70n, true)]);
    expect(summary).toEqual({ pendingCount: 2, paidCount: 1, pendingTotalWei: 53500n, paidTotalWei: 70n });
    // Cancelada pela distribuidora não é pendência nem pagamento.
    expect(summarizeBills([bill(1n, A, 13000n), bill(4n, A, 999n, false, true)]))
      .toEqual({ pendingCount: 1, paidCount: 0, pendingTotalWei: 13000n, paidTotalWei: 0n });
    expect(formatWei(13000n)).toContain("wei");
    expect(formatEth(13000n)).toBe("0.000000000000013 ETH");
  });

  it("oferece pagamento só para faturas pendentes da carteira conectada no Anvil", () => {
    const pending = bill(1n, A, 100n);
    expect(canOfferPayment(pending, { address: A, chainId: 31337 }, 31337)).toBe(true);
    expect(canOfferPayment(bill(5n, A, 100n, false, true), { address: A, chainId: 31337 }, 31337)).toBe(false);
    expect(canOfferPayment(pending, { address: B, chainId: 31337 }, 31337)).toBe(false);
    expect(canOfferPayment(pending, { address: A, chainId: 1 }, 31337)).toBe(false);
    expect(canOfferPayment(bill(1n, A, 100n, true), { address: A, chainId: 31337 }, 31337)).toBe(false);
    expect(canOfferPayment(pending, null, 31337)).toBe(false);
  });
});
