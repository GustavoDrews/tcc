import { describe, expect, it } from "vitest";
import type { EnergyReading } from "@tcc/types/src/index";
import { formatKwh } from "@tcc/ui";
import {
  addMonths,
  compareWithPrevious,
  monthLabel,
  monthOf,
  monthStart,
  monthlyHistory,
  peakMonth,
  summarizeMonth
} from "./monthly";

// Instante UTC de um horário civil em São Paulo (UTC−3, sem horário de verão desde 2019).
function sp(iso: string): bigint {
  return BigInt(Math.floor(Date.parse(`${iso}-03:00`) / 1000));
}

let sequence = 0n;
function reading(iso: string, energyWh: bigint): EnergyReading {
  sequence += 1n;
  return {
    timestamp: sp(iso),
    voltageMv: 220000n,
    currentMa: 1000n,
    activePowerMw: 220000n,
    energyWh,
    powerFactor: 950,
    sequence,
    tamperDetected: false,
    dataHash: `0x${sequence.toString(16).padStart(64, "0")}`
  };
}

describe("fuso e limites de mês", () => {
  it("agrupa em America/Sao_Paulo: 02:30 UTC do dia 1º ainda é o mês anterior", () => {
    const utc = BigInt(Date.parse("2026-03-01T02:30:00Z") / 1000);
    expect(monthOf(utc)).toEqual({ year: 2026, month: 2 });
    expect(monthOf(utc + 3600n)).toEqual({ year: 2026, month: 3 });
  });

  it("início do mês é a meia-noite local (03:00 UTC)", () => {
    expect(monthStart({ year: 2026, month: 3 })).toBe(BigInt(Date.parse("2026-03-01T03:00:00Z") / 1000));
    // Horário de verão histórico (2018: UTC−2 em janeiro) também é respeitado.
    expect(monthStart({ year: 2018, month: 1 })).toBe(BigInt(Date.parse("2018-01-01T02:00:00Z") / 1000));
  });

  it("addMonths atravessa o ano", () => {
    expect(addMonths({ year: 2025, month: 12 }, 1)).toEqual({ year: 2026, month: 1 });
    expect(addMonths({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(monthLabel({ year: 2026, month: 3 })).toBe("mar de 26");
  });
});

describe("consumo mensal por diferença de contadores", () => {
  const readings = [
    reading("2026-01-20T12:00:00", 10_000n),
    reading("2026-01-31T22:00:00", 10_400n), // ainda janeiro em SP (01/02 01:00 UTC)
    reading("2026-02-10T12:00:00", 11_000n),
    reading("2026-02-28T12:00:00", 11_900n),
    // março sem leitura
    reading("2026-04-02T12:00:00", 13_500n),
    reading("2026-04-30T23:30:00", 14_000n)
  ];

  it("usa base = última leitura antes do mês e fechamento = última leitura do mês", () => {
    const february = summarizeMonth(readings, { year: 2026, month: 2 });
    expect(february.baseline?.energyWh).toBe(10_400n);
    expect(february.closing?.energyWh).toBe(11_900n);
    expect(february.consumptionWh).toBe(1_500n);
    expect(february.partial).toBe(false);
    expect(formatKwh(february.consumptionWh!)).toBe("1,500 kWh");
  });

  it("primeiro mês sem leitura anterior é parcial (base = primeira leitura do mês)", () => {
    const january = summarizeMonth(readings, { year: 2026, month: 1 });
    expect(january.partial).toBe(true);
    expect(january.consumptionWh).toBe(400n);
  });

  it("mês sem leitura fica null e o intervalo vai inteiro para o mês do fechamento", () => {
    const history = monthlyHistory(readings);
    expect(history.map((month) => month.id)).toEqual(["2026-01", "2026-02", "2026-03", "2026-04"]);
    expect(history.map((month) => month.consumptionWh)).toEqual([400n, 1_500n, null, 2_100n]);
    expect(history[2].baseline?.energyWh).toBe(11_900n);
    expect(history[2].closing).toBeNull();
  });

  it("soma dos meses = último contador − primeiro (sem duplicar nem somar contadores)", () => {
    const total = monthlyHistory(readings).reduce((sum, month) => sum + (month.consumptionWh ?? 0n), 0n);
    expect(total).toBe(14_000n - 10_000n);
  });

  it("estende até o mês atual sem inventar valores", () => {
    const history = monthlyHistory(readings, { year: 2026, month: 6 });
    expect(history.slice(-2).map((month) => month.consumptionWh)).toEqual([null, null]);
  });

  it("compara só meses completos e calcula pico", () => {
    const history = monthlyHistory(readings);
    expect(compareWithPrevious(history, history[1])).toBeNull(); // janeiro parcial
    expect(compareWithPrevious(history, history[3])).toBeNull(); // março sem leitura
    const extended = monthlyHistory([...readings, reading("2026-05-31T12:00:00", 15_050n)]);
    const may = extended[4];
    expect(compareWithPrevious(extended, may)).toMatchObject({ deltaWh: 1_050n - 2_100n, deltaPermille: -500n });
    expect(peakMonth(history)?.id).toBe("2026-04");
  });

  it("histórico vazio ou com uma leitura", () => {
    expect(monthlyHistory([])).toEqual([]);
    const single = monthlyHistory([reading("2026-07-10T10:00:00", 500n)]);
    expect(single).toHaveLength(1);
    expect(single[0]).toMatchObject({ consumptionWh: 0n, partial: true });
  });
});
