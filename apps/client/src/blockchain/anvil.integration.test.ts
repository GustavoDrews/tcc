import { describe, expect, it } from "vitest";
import type { Hash } from "viem";
import { criarClientePublicoRegistro, abiRegistroEnergia } from "./conexoes";
import { resolverConfigBlockchain } from "./config";
import { segmentosConsumo, podeOferecerPagamento } from "./cliente";
import { garantirRegistroImplantado, encontrarTxPagamentoCobranca, carregarContextoCliente, enviarPagamentoCobranca } from "./registro";
import type { ProvedorInjetado } from "../types/window";

// Contas públicas padrão do Anvil (índices 1–4), usadas somente neste teste local.
const CLIENTE_A = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const CLIENTE_B = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const CLIENTE_C = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const SEM_MEDIDOR = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";

interface RespostaJsonRpc {
  result?: unknown;
  error?: { message: string };
}

function criarProvedorAnvil(): ProvedorInjetado {
  return {
    request: async <TResult>({ method, params }: { method: string; params?: unknown }): Promise<TResult> => {
      const resposta = await fetch(import.meta.env.VITE_URL_RPC_ANVIL ?? "http://127.0.0.1:8545", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
      });
      const corpo = await resposta.json() as RespostaJsonRpc;
      if (corpo.error) throw new Error(corpo.error.message);
      return corpo.result as TResult;
    },
    on: () => undefined,
    removeListener: () => undefined
  };
}


function preparar() {
  const config = resolverConfigBlockchain(
    import.meta.env.VITE_URL_RPC_ANVIL,
    import.meta.env.VITE_ENDERECO_REGISTRO_ENERGIA
  );
  return { config, publicClient: criarClientePublicoRegistro(config) };
}

// Tarifas do Seed (wei/Wh): ~R$ 0,98/kWh e ~R$ 1,04/kWh na cotação de referência.
const T1 = 81_000_000_000n;
const T2 = 86_000_000_000n;
const COBRANCA_14 = 184_000n * T2;

describe("integração do Client com o Anvil (cenário do Seed)", () => {
  it("resolve medidores, faturas e consumo por carteira a partir do contrato", async () => {
    const { config, publicClient } = preparar();
    const a = await carregarContextoCliente(publicClient, config, CLIENTE_A);
    const b = await carregarContextoCliente(publicClient, config, CLIENTE_B);
    const c = await carregarContextoCliente(publicClient, config, CLIENTE_C);

    expect(a.medidores.map((m) => m.medidor.id)).toEqual([1n]);
    expect(b.medidores.map((m) => m.medidor.id)).toEqual([2n]);
    expect(c.medidores.map((m) => m.medidor.id)).toEqual([3n]);

    // Seed: 4 faturas históricas pagas por medidor (ids 1..12) + pendentes 13, 14 (A) e 15 (B).
    expect(a.cobrancas.map((cobranca) => cobranca.id)).toEqual([1n, 2n, 3n, 4n, 13n, 14n]);
    expect(a.cobrancas.map((cobranca) => cobranca.consumoWh)).toEqual([165_000n, 175_000n, 162_000n, 178_000n, 158_000n, 184_000n]);
    expect(a.cobrancas.map((cobranca) => cobranca.valorWei)).toEqual([...[165_000n, 175_000n, 162_000n, 178_000n, 158_000n].map((wh) => wh * T1), COBRANCA_14]);
    expect(a.cobrancas.map((cobranca) => cobranca.paga)).toEqual([true, true, true, true, false, false]);
    expect(a.cobrancas.every((cobranca) => cobranca.cliente.toLowerCase() === CLIENTE_A.toLowerCase())).toBe(true);
    expect(b.cobrancas.map((cobranca) => cobranca.id)).toEqual([5n, 6n, 7n, 8n, 15n]);
    expect(c.cobrancas.map((cobranca) => cobranca.id)).toEqual([9n, 10n, 11n, 12n]);
    expect(c.cobrancas.every((cobranca) => cobranca.paga)).toBe(true);

    expect(segmentosConsumo(a.medidores[0].leituras).map((s) => s.consumoWh)).toEqual([165_000n, 175_000n, 162_000n, 178_000n, 158_000n, 184_000n]);
    expect(segmentosConsumo(c.medidores[0].leituras).map((s) => s.consumoWh)).toEqual([132_000n, 139_000n, 127_000n, 137_000n, 141_000n]);

    const estranho = await carregarContextoCliente(publicClient, config, SEM_MEDIDOR);
    expect(estranho.medidores).toEqual([]);
    expect(estranho.cobrancas).toEqual([]);
  });

  it("paga a fatura #13 com o ETH exato e a mostra como paga", async () => {
    const { config, publicClient } = preparar();
    const antes = await carregarContextoCliente(publicClient, config, CLIENTE_A);
    const cobranca = antes.cobrancas.find((entrada) => entrada.id === 13n);
    if (!cobranca || cobranca.paga) return; // já pago em uma execução anterior neste Anvil

    expect(podeOferecerPagamento(cobranca, { endereco: CLIENTE_A, chainId: 31337 }, 31337)).toBe(true);
    const owner = await publicClient.readContract({
      address: config.enderecoRegistro,
      abi: (await import("./conexoes")).abiRegistroEnergia,
      functionName: "owner"
    }) as `0x${string}`;
    const ownerAntes = await publicClient.getBalance({ address: owner });

    let enviada: Hash | undefined;
    const resultado = await enviarPagamentoCobranca(
      publicClient, config, CLIENTE_A, criarProvedorAnvil(), 13n,
      (hash) => { enviada = hash; }, () => undefined
    );
    expect(resultado.hash).toBe(enviada);
    expect(resultado.eventoCobrancaPagaEncontrado).toBe(true);
    expect(await encontrarTxPagamentoCobranca(publicClient, config, 13n)).toBe(resultado.hash);
    expect(await publicClient.getBalance({ address: owner })).toBe(ownerAntes + cobranca.valorWei);

    const depois = await carregarContextoCliente(publicClient, config, CLIENTE_A);
    expect(depois.cobrancas.find((entrada) => entrada.id === 13n)?.paga).toBe(true);
    expect(podeOferecerPagamento(depois.cobrancas.find((entrada) => entrada.id === 13n)!, { endereco: CLIENTE_A, chainId: 31337 }, 31337)).toBe(false);
    await expect(
      enviarPagamentoCobranca(publicClient, config, CLIENTE_A, criarProvedorAnvil(), 13n, () => undefined, () => undefined)
    ).rejects.toThrow("já está paga");
    await expect(
      enviarPagamentoCobranca(publicClient, config, CLIENTE_B, criarProvedorAnvil(), 14n, () => undefined, () => undefined)
    ).rejects.toThrow("não pertence");
  });
  // Chama pagarCobranca direto no contrato (sem pré-checks do cliente) para provar que o contrato é a autoridade.
  async function simularPagamento(idCobranca: bigint, conta: string, valor: bigint) {
    const { config, publicClient } = preparar();
    return publicClient.simulateContract({
      address: config.enderecoRegistro,
      abi: abiRegistroEnergia,
      functionName: "pagarCobranca",
      args: [idCobranca],
      value: valor,
      account: conta as `0x${string}`
    });
  }

  it("o contrato rejeita pagador errado, valor errado e pagamento duplo", async () => {
    await expect(simularPagamento(14n, CLIENTE_B, COBRANCA_14)).rejects.toThrow(/NaoClienteDaCobranca/);
    await expect(simularPagamento(14n, CLIENTE_A, COBRANCA_14 - 1n)).rejects.toThrow(/ValorPagamentoIncorreto/);
    await expect(simularPagamento(14n, CLIENTE_A, COBRANCA_14 + 1n)).rejects.toThrow(/ValorPagamentoIncorreto/);
    await expect(simularPagamento(1n, CLIENTE_A, 165_000n * T1)).rejects.toThrow(/CobrancaJaPaga/);
    const { config, publicClient } = preparar();
    const a = await carregarContextoCliente(publicClient, config, CLIENTE_A);
    expect(a.cobrancas.find((cobranca) => cobranca.id === 14n)?.paga).toBe(false);
  });

  it("expõe leituras completas, tarifas históricas e valores bigint exatos", async () => {
    const { config, publicClient } = preparar();
    const a = await carregarContextoCliente(publicClient, config, CLIENTE_A);
    const b = await carregarContextoCliente(publicClient, config, CLIENTE_B);
    const c = await carregarContextoCliente(publicClient, config, CLIENTE_C);
    expect(a.medidores[0].leituras.map((r) => r.energiaWh)).toEqual([1_200_000n, 1_365_000n, 1_540_000n, 1_702_000n, 1_880_000n, 2_038_000n, 2_222_000n]);
    expect(b.medidores[0].leituras.map((r) => r.energiaWh)).toEqual([4_620_000n, 4_835_000n, 5_048_000n, 5_259_000n, 5_470_000n, 5_688_000n]);
    expect(c.medidores[0].leituras.map((r) => r.energiaWh)).toEqual([1_680_000n, 1_812_000n, 1_951_000n, 2_078_000n, 2_215_000n, 2_356_000n]);
    expect(a.cobrancas.map((cobranca) => cobranca.tarifaWeiPorWh)).toEqual([T1, T1, T1, T1, T1, T2]);
    expect(b.cobrancas.filter((cobranca) => !cobranca.paga).map((cobranca) => [cobranca.id, cobranca.consumoWh, cobranca.tarifaWeiPorWh, cobranca.valorWei]))
      .toEqual([[15n, 218_000n, T2, 218_000n * T2]]);
    expect(a.medidores.every((m) => m.medidor.ativo)).toBe(true);
    for (const carteira of [CLIENTE_A, CLIENTE_B, CLIENTE_C, CLIENTE_A]) {
      const ctx = await carregarContextoCliente(publicClient, config, carteira as `0x${string}`);
      expect(ctx.conta).toBe(carteira);
      expect(ctx.cobrancas.every((cobranca) => cobranca.cliente.toLowerCase() === carteira.toLowerCase())).toBe(true);
    }
  });

  it("lê a versão informativa do firmware, cadastrada junto do medidor (cenário do Seed)", async () => {
    const { config, publicClient } = preparar();
    for (const carteira of [CLIENTE_A, CLIENTE_B, CLIENTE_C] as const) {
      const [visao] = (await carregarContextoCliente(publicClient, config, carteira)).medidores;
      expect(visao.medidor.versaoFirmware).toBe(10_000n);
      expect(visao.trocaCliente.cliente).toBe("0x0000000000000000000000000000000000000000");
    }
  });

  it("informa registry ausente e rede errada", async () => {
    const { config, publicClient } = preparar();
    await expect(garantirRegistroImplantado(publicClient, { ...config, enderecoRegistro: SEM_MEDIDOR }))
      .rejects.toThrow("Registro não encontrado");
    await expect(garantirRegistroImplantado(publicClient, { ...config, chainId: 1 as never })).rejects.toThrow("esperada a rede #1");
  });
});
