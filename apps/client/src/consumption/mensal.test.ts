import { describe, expect, it } from "vitest";
import type { Leitura } from "@tcc/types/src/index";
import { formatarKwh } from "@tcc/ui";
import {
  somarMeses,
  compararComAnterior,
  rotuloMes,
  mesDe,
  inicioMes,
  historicoMensal,
  mesPico,
  resumirMes
} from "./mensal";

// Instante UTC de um horário civil em São Paulo (UTC−3, sem horário de verão desde 2019).
function sp(iso: string): bigint {
  return BigInt(Math.floor(Date.parse(`${iso}-03:00`) / 1000));
}

let sequencia = 0n;
function leitura(iso: string, energiaWh: bigint): Leitura {
  sequencia += 1n;
  return {
    timestamp: sp(iso),
    tensaoMv: 220000n,
    correnteMa: 1000n,
    potenciaAtivaMw: 220000n,
    energiaWh,
    fatorPotencia: 950,
    sequencia,
    violacaoDetectada: false,
    hashDados: `0x${sequencia.toString(16).padStart(64, "0")}`
  };
}

describe("fuso e limites de mês", () => {
  it("agrupa em America/Sao_Paulo: 02:30 UTC do dia 1º ainda é o mês anterior", () => {
    const utc = BigInt(Date.parse("2026-03-01T02:30:00Z") / 1000);
    expect(mesDe(utc)).toEqual({ ano: 2026, mes: 2 });
    expect(mesDe(utc + 3600n)).toEqual({ ano: 2026, mes: 3 });
  });

  it("início do mês é a meia-noite local (03:00 UTC)", () => {
    expect(inicioMes({ ano: 2026, mes: 3 })).toBe(BigInt(Date.parse("2026-03-01T03:00:00Z") / 1000));
    // Horário de verão histórico (2018: UTC−2 em janeiro) também é respeitado.
    expect(inicioMes({ ano: 2018, mes: 1 })).toBe(BigInt(Date.parse("2018-01-01T02:00:00Z") / 1000));
  });

  it("somarMeses atravessa o ano", () => {
    expect(somarMeses({ ano: 2025, mes: 12 }, 1)).toEqual({ ano: 2026, mes: 1 });
    expect(somarMeses({ ano: 2026, mes: 1 }, -1)).toEqual({ ano: 2025, mes: 12 });
    expect(rotuloMes({ ano: 2026, mes: 3 })).toBe("mar de 26");
  });
});

describe("consumo mensal por diferença de contadores", () => {
  const leituras = [
    leitura("2026-01-20T12:00:00", 10_000n),
    leitura("2026-01-31T22:00:00", 10_400n), // ainda janeiro em SP (01/02 01:00 UTC)
    leitura("2026-02-10T12:00:00", 11_000n),
    leitura("2026-02-28T12:00:00", 11_900n),
    // março sem leitura
    leitura("2026-04-02T12:00:00", 13_500n),
    leitura("2026-04-30T23:30:00", 14_000n)
  ];

  it("usa base = última leitura antes do mês e fechamento = última leitura do mês", () => {
    const fevereiro = resumirMes(leituras, { ano: 2026, mes: 2 });
    expect(fevereiro.linhaBase?.energiaWh).toBe(10_400n);
    expect(fevereiro.fechando?.energiaWh).toBe(11_900n);
    expect(fevereiro.consumoWh).toBe(1_500n);
    expect(fevereiro.parcial).toBe(false);
    expect(formatarKwh(fevereiro.consumoWh!)).toBe("1,500 kWh");
  });

  it("primeiro mês sem leitura anterior é parcial (base = primeira leitura do mês)", () => {
    const janeiro = resumirMes(leituras, { ano: 2026, mes: 1 });
    expect(janeiro.parcial).toBe(true);
    expect(janeiro.consumoWh).toBe(400n);
  });

  it("mês sem leitura fica null e o intervalo vai inteiro para o mês do fechamento", () => {
    const historico = historicoMensal(leituras);
    expect(historico.map((mes) => mes.id)).toEqual(["2026-01", "2026-02", "2026-03", "2026-04"]);
    expect(historico.map((mes) => mes.consumoWh)).toEqual([400n, 1_500n, null, 2_100n]);
    expect(historico[2].linhaBase?.energiaWh).toBe(11_900n);
    expect(historico[2].fechando).toBeNull();
  });

  it("soma dos meses = último contador − primeiro (sem duplicar nem somar contadores)", () => {
    const total = historicoMensal(leituras).reduce((soma, mes) => soma + (mes.consumoWh ?? 0n), 0n);
    expect(total).toBe(14_000n - 10_000n);
  });

  it("estende até o mês atual sem inventar valores", () => {
    const historico = historicoMensal(leituras, { ano: 2026, mes: 6 });
    expect(historico.slice(-2).map((mes) => mes.consumoWh)).toEqual([null, null]);
  });

  it("compara só meses completos e calcula pico", () => {
    const historico = historicoMensal(leituras);
    expect(compararComAnterior(historico, historico[1])).toBeNull(); // janeiro parcial
    expect(compararComAnterior(historico, historico[3])).toBeNull(); // março sem leitura
    const estendido = historicoMensal([...leituras, leitura("2026-05-31T12:00:00", 15_050n)]);
    const talvez = estendido[4];
    expect(compararComAnterior(estendido, talvez)).toMatchObject({ deltaWh: 1_050n - 2_100n, deltaPorMil: -500n });
    expect(mesPico(historico)?.id).toBe("2026-04");
  });

  it("histórico vazio ou com uma leitura", () => {
    expect(historicoMensal([])).toEqual([]);
    const unica = historicoMensal([leitura("2026-07-10T10:00:00", 500n)]);
    expect(unica).toHaveLength(1);
    expect(unica[0]).toMatchObject({ consumoWh: 0n, parcial: true });
  });
});
