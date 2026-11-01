import { describe, expect, it } from "vitest";
import type { Cobranca, Leitura, Medidor } from "@tcc/types/src/index";
import { stringToHex } from "viem";
import { cobrancaComViolacao, montarExtrato } from "./extrato";

const CLIENTE = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const rede = { enderecoRegistro: "0x5FbDB2315678afecb367f032d93F642f64180aa3" as const, chainId: 31337 };

function leitura(energiaWh: bigint, timestamp: bigint): Leitura {
  return { timestamp, tensaoMv: 1n, correnteMa: 1n, potenciaAtivaMw: 1n, energiaWh, fatorPotencia: 1, sequencia: timestamp, violacaoDetectada: false, hashDados: `0x${"cd".repeat(32)}` };
}

const medidor = {
  medidor: { id: 1n, idDispositivo: stringToHex("DEMO-001", { size: 32 }), ativo: true } as Medidor,
  leituras: [leitura(10_000n, 100n), leitura(10_130n, 200n), leitura(10_400n, 300n)]
};

const cobranca: Cobranca = {
  id: 2n,
  idMedidor: 1n,
  cliente: CLIENTE,
  inicioPeriodo: 200n,
  fimPeriodo: 300n,
  indiceLeituraInicial: 1n,
  indiceLeituraFinal: 2n,
  consumoWh: 270n,
  tarifaWeiPorWh: 150n,
  valorWei: 40_500n,
  vencimento: 1_000n,
  paga: false,
  criadaEm: 350n,
  pagaEm: 0n,
  cancelada: false
};

describe("montarExtrato", () => {
  it("reproduz os dados da cobrança existente e confere o consumo pelas leituras de borda", () => {
    const extrato = montarExtrato(cobranca, [medidor], rede, 500n);
    expect(extrato).toMatchObject({
      idCobranca: 2n,
      idMedidor: 1n,
      idDispositivo: medidor.medidor.idDispositivo,
      cliente: CLIENTE,
      inicioPeriodo: 200n,
      fimPeriodo: 300n,
      consumoWh: 270n,
      tarifaWeiPorWh: 150n,
      valorWei: 40_500n,
      vencimento: 1_000n,
      criadaEm: 350n,
      estado: "pendente",
      pagaEm: null,
      leiturasCoerentes: true,
      violacaoDetectada: false,
      enderecoRegistro: rede.enderecoRegistro,
      chainId: 31337,
      emitidoEm: 500n
    });
    expect(extrato.leituraInicial?.energiaWh).toBe(10_130n);
    expect(extrato.leituraFinal?.energiaWh).toBe(10_400n);
  });

  it("deriva paga e vencida sem alterar valores", () => {
    expect(montarExtrato({ ...cobranca, paga: true, pagaEm: 900n }, [medidor], rede, 5_000n)).toMatchObject({ estado: "paga", pagaEm: 900n, valorWei: 40_500n });
    expect(montarExtrato(cobranca, [medidor], rede, 5_000n).estado).toBe("vencida");
  });

  it("campos indisponíveis ficam nulos, sem inventar dados", () => {
    const extrato = montarExtrato(cobranca, [], rede, 500n);
    expect(extrato.idDispositivo).toBeNull();
    expect(extrato.leituraInicial).toBeNull();
    expect(extrato.leiturasCoerentes).toBeNull();
    expect(extrato.valorWei).toBe(40_500n);
  });

  it("marca violação pela leitura final do período", () => {
    const comViolacao = { ...medidor, leituras: [...medidor.leituras.slice(0, 2), { ...medidor.leituras[2], violacaoDetectada: true }] };
    expect(montarExtrato(cobranca, [comViolacao], rede, 500n).violacaoDetectada).toBe(true);
    expect(cobrancaComViolacao(cobranca, [comViolacao])).toBe(true);
    // Violação depois do período (só na leitura 2) não marca a cobrança que termina na leitura 1.
    expect(cobrancaComViolacao({ idMedidor: 1n, indiceLeituraFinal: 1n }, [comViolacao])).toBe(false);
    expect(cobrancaComViolacao(cobranca, [])).toBe(false);
  });

  it("não modifica o objeto da cobrança", () => {
    const congelado = Object.freeze({ ...cobranca });
    expect(() => montarExtrato(congelado, [medidor], rede, 500n)).not.toThrow();
    expect(congelado.valorWei).toBe(40_500n);
  });
});
