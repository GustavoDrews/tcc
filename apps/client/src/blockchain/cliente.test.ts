import { describe, expect, it } from "vitest";
import type { Cobranca, Leitura } from "@tcc/types/src/index";
import {
  podeOferecerPagamento,
  segmentosConsumo,
  selecionarCobrancasDoCliente,
  selecionarIdsMedidoresDoCliente,
  resumirCobrancas,
  consumoTotalWh
} from "./cliente";
import { formatarEth, formatarWei } from "@tcc/ui";

const A = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;
const B = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;
const OWNER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;

function leitura(energiaWh: bigint, sequencia: bigint): Leitura {
  return {
    timestamp: 1000n + sequencia, tensaoMv: 1n, correnteMa: 1n, potenciaAtivaMw: 1n,
    energiaWh, fatorPotencia: 900, sequencia, violacaoDetectada: false, hashDados: `0x${"00".repeat(32)}`
  };
}

function cobranca(id: bigint, cliente: `0x${string}`, valorWei: bigint, paga = false, cancelada = false): Cobranca {
  return {
    id, idMedidor: 1n, cliente, inicioPeriodo: 0n, fimPeriodo: 1n, indiceLeituraInicial: 0n, indiceLeituraFinal: 1n,
    consumoWh: 10n, tarifaWeiPorWh: valorWei / 10n, valorWei, vencimento: 9n, paga, criadaEm: 1n, pagaEm: paga ? 2n : 0n, cancelada
  };
}

describe("contexto do cliente", () => {
  it("filtra medidores e faturas pela carteira conectada, sem diferenciar maiúsculas", () => {
    const associacoes = [{ idMedidor: 1n, cliente: A }, { idMedidor: 2n, cliente: B }];
    expect(selecionarIdsMedidoresDoCliente(associacoes, A)).toEqual([1n]);
    expect(selecionarIdsMedidoresDoCliente(associacoes, OWNER)).toEqual([]);
    const cobrancas = [cobranca(1n, A, 100n), cobranca(2n, B, 200n)];
    expect(selecionarCobrancasDoCliente(cobrancas, A.toLowerCase() as `0x${string}`).map((b) => b.id)).toEqual([1n]);
    expect(selecionarCobrancasDoCliente(cobrancas, OWNER)).toEqual([]);
  });

  it("calcula o consumo entre leituras e sinaliza contador decrescente", () => {
    const segmentos = segmentosConsumo([leitura(100n, 1n), leitura(230n, 2n), leitura(500n, 3n)]);
    expect(segmentos.map((s) => s.consumoWh)).toEqual([130n, 270n]);
    expect(consumoTotalWh(segmentos)).toBe(400n);
    const reset = segmentosConsumo([leitura(500n, 1n), leitura(20n, 2n)]);
    expect(reset[0].consumoWh).toBeNull();
    expect(consumoTotalWh(reset)).toBe(0n);
    expect(segmentosConsumo([leitura(1n, 1n)])).toEqual([]);
  });

  it("resume faturas com totais bigint e formata wei/ETH sem perda de precisão", () => {
    const resumo = resumirCobrancas([cobranca(1n, A, 13000n), cobranca(2n, A, 40500n), cobranca(3n, A, 70n, true)]);
    expect(resumo).toEqual({ quantidadePendentes: 2, quantidadePagas: 1, totalPendenteWei: 53500n, totalPagoWei: 70n });
    // Cancelada pela distribuidora não é pendência nem pagamento.
    expect(resumirCobrancas([cobranca(1n, A, 13000n), cobranca(4n, A, 999n, false, true)]))
      .toEqual({ quantidadePendentes: 1, quantidadePagas: 0, totalPendenteWei: 13000n, totalPagoWei: 0n });
    expect(formatarWei(13000n)).toContain("wei");
    expect(formatarEth(13000n)).toBe("0.000000000000013 ETH");
  });

  it("oferece pagamento só para faturas pendentes da carteira conectada no Anvil", () => {
    const pendente = cobranca(1n, A, 100n);
    expect(podeOferecerPagamento(pendente, { endereco: A, chainId: 31337 }, 31337)).toBe(true);
    expect(podeOferecerPagamento(cobranca(5n, A, 100n, false, true), { endereco: A, chainId: 31337 }, 31337)).toBe(false);
    expect(podeOferecerPagamento(pendente, { endereco: B, chainId: 31337 }, 31337)).toBe(false);
    expect(podeOferecerPagamento(pendente, { endereco: A, chainId: 1 }, 31337)).toBe(false);
    expect(podeOferecerPagamento(cobranca(1n, A, 100n, true), { endereco: A, chainId: 31337 }, 31337)).toBe(false);
    expect(podeOferecerPagamento(pendente, null, 31337)).toBe(false);
  });
});
