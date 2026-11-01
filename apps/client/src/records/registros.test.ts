import { describe, expect, it } from "vitest";
import type { Leitura } from "@tcc/types/src/index";
import type { Hex } from "viem";
import { montarRegistros, confirmacoes, type EventoLeituraChain } from "./registros";
import { formatarKwh } from "@tcc/ui";

function leitura(sequencia: bigint, energiaWh: bigint, alteracoes: Partial<Leitura> = {}): Leitura {
  const hashDados = `0x${sequencia.toString(16).padStart(64, "0")}` as Hex;
  return { timestamp: 1_800_000_000n + sequencia * 86_400n, tensaoMv: 220_000n, correnteMa: 1_000n, potenciaAtivaMw: 220_000n, energiaWh, fatorPotencia: 950, sequencia, violacaoDetectada: false, hashDados, ...alteracoes };
}
function evento(r: Leitura, blockNumber: bigint, alteracoes: Partial<EventoLeituraChain> = {}): EventoLeituraChain {
  return { sequencia: r.sequencia, timestamp: r.timestamp, hashDados: r.hashDados, violacaoDetectada: r.violacaoDetectada, blockNumber, blockTimestamp: r.timestamp + 5n, transactionHash: `0x${blockNumber.toString(16).padStart(64, "0")}`, logIndex: 0, ...alteracoes };
}

describe("confirmations", () => {
  it("conta o próprio bloco e recusa bloco além do último observado", () => {
    expect(confirmacoes(10n, 10n)).toBe(1n);
    expect(confirmacoes(10n, 4n)).toBe(7n);
    expect(confirmacoes(10n, 11n)).toBeNull();
  });
});

describe("montarRegistros", () => {
  const r1 = leitura(1n, 1_000_000n);
  const r2 = leitura(2n, 1_005_000n);
  const r5 = leitura(5n, 1_005_000n); // lacuna de sequência é válida; contador igual = consumo zero

  it("associa por sequence (não pela posição), ordena e calcula o consumo em bigint", () => {
    const { registros, eventosOrfaos } = montarRegistros([r5, r1, r2], { ultimoBloco: 30n, eventos: [evento(r5, 30n), evento(r2, 20n), evento(r1, 10n)] });
    expect(registros.map((lancamento) => lancamento.leitura.sequencia)).toEqual([1n, 2n, 5n]);
    expect(registros.map((lancamento) => lancamento.evento?.blockNumber)).toEqual([10n, 20n, 30n]);
    expect(registros.map((lancamento) => lancamento.confirmacoes)).toEqual([21n, 11n, 1n]);
    expect(registros.map((lancamento) => lancamento.status)).toEqual(["encontrado", "encontrado", "encontrado"]);
    expect(registros.map((lancamento) => lancamento.consumo)).toEqual([{ tipo: "primeiro" }, { tipo: "ok", wh: 5_000n }, { tipo: "ok", wh: 0n }]);
    expect(eventosOrfaos).toEqual([]);
  });

  it("mantém horário da medição e horário do bloco separados", () => {
    const [lancamento] = montarRegistros([r1], { ultimoBloco: 10n, eventos: [evento(r1, 10n, { blockTimestamp: r1.timestamp + 90n })] }).registros;
    expect(lancamento.leitura.timestamp).toBe(r1.timestamp);
    expect(lancamento.evento?.blockTimestamp).toBe(r1.timestamp + 90n);
  });

  it("contador regressivo é inconsistência, nunca consumo negativo", () => {
    const baixo = leitura(3n, 999_000n);
    const [, segundo] = montarRegistros([r1, baixo], { ultimoBloco: 2n, eventos: [evento(r1, 1n), evento(baixo, 2n)] }).registros;
    expect(segundo.consumo).toEqual({ tipo: "diminuiu", wh: 1_000n });
  });

  it("delta exato com contadores acima de 2^53", () => {
    const grande = leitura(1n, 9_007_199_254_740_993n);
    const maior = leitura(2n, 9_007_199_254_740_995n);
    const [, segundo] = montarRegistros([grande, maior], { ultimoBloco: 2n, eventos: [] }).registros;
    expect(segundo.consumo).toEqual({ tipo: "ok", wh: 2n });
    expect(formatarKwh(maior.energiaWh)).toBe(formatarKwh(9_007_199_254_740_995n));
  });

  it("evento ausente vira não localizado, sem bloco nem confirmações", () => {
    const [lancamento] = montarRegistros([r1], { ultimoBloco: 5n, eventos: [] }).registros;
    expect(lancamento).toMatchObject({ status: "nao-encontrado", confirmacoes: null });
    expect(lancamento.evento).toBeUndefined();
  });

  it("evento duplicado ou incompatível é inconsistente, sem escolher um evento", () => {
    const duplicados = montarRegistros([r1], { ultimoBloco: 5n, eventos: [evento(r1, 1n), evento(r1, 2n)] }).registros[0];
    expect(duplicados).toMatchObject({ status: "inconsistente", pendencia: "2 eventos para a mesma sequência" });
    expect(duplicados.evento).toBeUndefined();
    const divergencias: Array<[Partial<EventoLeituraChain>, string]> = [
      [{ hashDados: `0x${"00".repeat(32)}` }, "Código"],
      [{ timestamp: r1.timestamp + 1n }, "Horário"],
      [{ violacaoDetectada: true }, "violação"]
    ];
    for (const [mudanca, texto] of divergencias) {
      const [lancamento] = montarRegistros([r1], { ultimoBloco: 5n, eventos: [evento(r1, 1n, mudanca)] }).registros;
      expect(lancamento.status).toBe("inconsistente");
      expect(lancamento.pendencia).toContain(texto);
      expect(lancamento.evento?.blockNumber).toBe(1n);
    }
  });

  it("leitura repetida e evento órfão são expostos", () => {
    const { registros, eventosOrfaos } = montarRegistros([r1, r1], { ultimoBloco: 5n, eventos: [evento(r1, 1n), evento(r2, 2n)] });
    expect(registros.map((lancamento) => lancamento.status)).toEqual(["inconsistente", "inconsistente"]);
    expect(eventosOrfaos.map((orfao) => orfao.sequencia)).toEqual([2n]);
  });
});
