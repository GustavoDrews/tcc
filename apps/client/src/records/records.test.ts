import { describe, expect, it } from "vitest";
import type { EnergyReading } from "@tcc/types/src/index";
import type { Hex } from "viem";
import { buildRecords, confirmations, type ChainReadingEvent } from "./records";
import { formatKwh } from "@tcc/ui";

function reading(sequence: bigint, energyWh: bigint, overrides: Partial<EnergyReading> = {}): EnergyReading {
  const dataHash = `0x${sequence.toString(16).padStart(64, "0")}` as Hex;
  return { timestamp: 1_800_000_000n + sequence * 86_400n, voltageMv: 220_000n, currentMa: 1_000n, activePowerMw: 220_000n, energyWh, powerFactor: 950, sequence, tamperDetected: false, dataHash, ...overrides };
}
function event(r: EnergyReading, blockNumber: bigint, overrides: Partial<ChainReadingEvent> = {}): ChainReadingEvent {
  return { sequence: r.sequence, timestamp: r.timestamp, dataHash: r.dataHash, tamperDetected: r.tamperDetected, blockNumber, blockTimestamp: r.timestamp + 5n, transactionHash: `0x${blockNumber.toString(16).padStart(64, "0")}`, logIndex: 0, ...overrides };
}

describe("confirmations", () => {
  it("conta o próprio bloco e recusa bloco além do último observado", () => {
    expect(confirmations(10n, 10n)).toBe(1n);
    expect(confirmations(10n, 4n)).toBe(7n);
    expect(confirmations(10n, 11n)).toBeNull();
  });
});

describe("buildRecords", () => {
  const r1 = reading(1n, 1_000_000n);
  const r2 = reading(2n, 1_005_000n);
  const r5 = reading(5n, 1_005_000n); // lacuna de sequência é válida; contador igual = consumo zero

  it("associa por sequence (não pela posição), ordena e calcula o consumo em bigint", () => {
    const { records, orphanEvents } = buildRecords([r5, r1, r2], { latestBlock: 30n, events: [event(r5, 30n), event(r2, 20n), event(r1, 10n)] });
    expect(records.map((record) => record.reading.sequence)).toEqual([1n, 2n, 5n]);
    expect(records.map((record) => record.event?.blockNumber)).toEqual([10n, 20n, 30n]);
    expect(records.map((record) => record.confirmations)).toEqual([21n, 11n, 1n]);
    expect(records.map((record) => record.status)).toEqual(["found", "found", "found"]);
    expect(records.map((record) => record.consumption)).toEqual([{ kind: "first" }, { kind: "ok", wh: 5_000n }, { kind: "ok", wh: 0n }]);
    expect(orphanEvents).toEqual([]);
  });

  it("mantém horário da medição e horário do bloco separados", () => {
    const [record] = buildRecords([r1], { latestBlock: 10n, events: [event(r1, 10n, { blockTimestamp: r1.timestamp + 90n })] }).records;
    expect(record.reading.timestamp).toBe(r1.timestamp);
    expect(record.event?.blockTimestamp).toBe(r1.timestamp + 90n);
  });

  it("contador regressivo é inconsistência, nunca consumo negativo", () => {
    const low = reading(3n, 999_000n);
    const [, second] = buildRecords([r1, low], { latestBlock: 2n, events: [event(r1, 1n), event(low, 2n)] }).records;
    expect(second.consumption).toEqual({ kind: "decreased", wh: 1_000n });
  });

  it("delta exato com contadores acima de 2^53", () => {
    const big = reading(1n, 9_007_199_254_740_993n);
    const bigger = reading(2n, 9_007_199_254_740_995n);
    const [, second] = buildRecords([big, bigger], { latestBlock: 2n, events: [] }).records;
    expect(second.consumption).toEqual({ kind: "ok", wh: 2n });
    expect(formatKwh(bigger.energyWh)).toBe(formatKwh(9_007_199_254_740_995n));
  });

  it("evento ausente vira não localizado, sem bloco nem confirmações", () => {
    const [record] = buildRecords([r1], { latestBlock: 5n, events: [] }).records;
    expect(record).toMatchObject({ status: "not-found", confirmations: null });
    expect(record.event).toBeUndefined();
  });

  it("evento duplicado ou incompatível é inconsistente, sem escolher um evento", () => {
    const duplicated = buildRecords([r1], { latestBlock: 5n, events: [event(r1, 1n), event(r1, 2n)] }).records[0];
    expect(duplicated).toMatchObject({ status: "inconsistent", issue: "2 eventos para a mesma sequência" });
    expect(duplicated.event).toBeUndefined();
    const mismatches: Array<[Partial<ChainReadingEvent>, string]> = [
      [{ dataHash: `0x${"00".repeat(32)}` }, "Código"],
      [{ timestamp: r1.timestamp + 1n }, "Horário"],
      [{ tamperDetected: true }, "violação"]
    ];
    for (const [change, text] of mismatches) {
      const [record] = buildRecords([r1], { latestBlock: 5n, events: [event(r1, 1n, change)] }).records;
      expect(record.status).toBe("inconsistent");
      expect(record.issue).toContain(text);
      expect(record.event?.blockNumber).toBe(1n);
    }
  });

  it("leitura repetida e evento órfão são expostos", () => {
    const { records, orphanEvents } = buildRecords([r1, r1], { latestBlock: 5n, events: [event(r1, 1n), event(r2, 2n)] });
    expect(records.map((record) => record.status)).toEqual(["inconsistent", "inconsistent"]);
    expect(orphanEvents.map((orphan) => orphan.sequence)).toEqual([2n]);
  });
});
