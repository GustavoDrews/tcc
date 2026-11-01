import { describe, expect, it } from "vitest";
import { criarClientePublicoRegistro } from "./conexoes";
import { resolverConfigBlockchain } from "./config";
import { carregarRetratoRegistro, enviarEscritaRegistro } from "./registro";
import { estadoMedidor } from "../meters/estadoMedidor";
import type { ProvedorInjetado } from "../types/window";
import type { Hash } from "viem";

interface RespostaJsonRpc {
  result?: unknown;
  error?: { message: string };
}

function criarProvedorAnvil(): ProvedorInjetado {
  // As escritas precisam ir ao mesmo nó usado nas leituras, nunca a uma porta local fixa no código.
  const urlRpc = import.meta.env.VITE_URL_RPC_ANVIL ?? "http://127.0.0.1:8545";
  return {
    request: async <TResult>({ method, params }: {
      method: string;
      params?: unknown;
    }): Promise<TResult> => {
      const resposta = await fetch(urlRpc, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
      });
      const corpo = await resposta.json() as RespostaJsonRpc;
      if (corpo.error) throw new Error(corpo.error.message);
      if (!("result" in corpo)) throw new Error("Anvil RPC response did not contain a result.");
      return corpo.result as TResult;
    },
    on: () => undefined,
    removeListener: () => undefined
  };
}


describe("integração do Distributor com o Anvil", () => {
  it("lê o estado do Seed, cria uma fatura e informa escritas administrativas rejeitadas", async () => {
    const config = resolverConfigBlockchain(
      import.meta.env.VITE_URL_RPC_ANVIL,
      import.meta.env.VITE_ENDERECO_REGISTRO_ENERGIA
    );
    const clientePublico = criarClientePublicoRegistro(config);
    const inicial = await carregarRetratoRegistro(clientePublico, config);
    expect(inicial.medidores).toHaveLength(3);
    expect(inicial.medidores.map((medidor) => medidor.leituras.length)).toEqual([7, 6, 6]);
    // Seed: os três medidores têm a versão informativa 1.0.0 e nenhum estado de atualização.
    expect(inicial.medidores.map((medidor) => medidor.medidor.versaoFirmware)).toEqual([10_000n, 10_000n, 10_000n]);
    expect(inicial.medidores.every((medidor) => estadoMedidor(medidor).pendencias.length === 0 || estadoMedidor(medidor).pendencias[0] === "aguardando-ativacao")).toBe(true);
    // Seed: 12 faturas históricas pagas (ids 1..12) + 3 pendentes (13..15).
    expect(inicial.cobrancas.filter((cobranca) => cobranca.paga)).toHaveLength(12);
    // Tarifas do Seed: 81e9 e depois 86e9 wei/Wh (~R$ 0,98 e ~R$ 1,04/kWh na cotação de referência).
    expect(inicial.cobrancas.filter((cobranca) => !cobranca.paga).map((cobranca) => cobranca.valorWei)).toEqual([158_000n * 81_000_000_000n, 184_000n * 86_000_000_000n, 218_000n * 86_000_000_000n]);

    const fases: string[] = [];
    let hashEnviado: Hash | undefined;
    const vencimento = BigInt(Math.floor(Date.now() / 1000) + 86400);
    const resultado = await enviarEscritaRegistro(
      clientePublico,
      config,
      inicial.owner,
      criarProvedorAnvil(),
      { functionName: "criarCobranca", args: [3n, 4n, 5n, vencimento] },
      (fase) => {
        fases.push(fase.fase);
        if ("hash" in fase) hashEnviado = fase.hash;
      }
    );
    expect(hashEnviado).toMatch(/^0x[0-9a-f]{64}$/i);
    expect(resultado.hash).toBe(hashEnviado);
    expect(resultado.recibo.status).toBe("success");
    expect(fases).toEqual(["preparando", "aguardando-carteira", "enviada", "confirmando"]);

    const depoisDaCriacao = await carregarRetratoRegistro(clientePublico, config);
    expect(depoisDaCriacao.cobrancas).toHaveLength(16);
    expect(depoisDaCriacao.cobrancas[15].consumoWh).toBe(141_000n);
    expect(depoisDaCriacao.cobrancas[15].paga).toBe(false);

    await expect(
      enviarEscritaRegistro(
        clientePublico,
        config,
        "0x000000000000000000000000000000000000dEaD",
        criarProvedorAnvil(),
        { functionName: "setTarifa", args: [2n] }
      )
    ).rejects.toThrow();
  });
});
