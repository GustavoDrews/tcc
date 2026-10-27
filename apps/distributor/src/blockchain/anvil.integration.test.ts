import { describe, expect, it } from "vitest";
import { createRegistryPublicClient } from "./clients";
import { resolveBlockchainConfig } from "./config";
import { loadRegistrySnapshot, submitRegistryWrite } from "./registry";
import { meterStatus } from "../meters/meterStatus";
import type { InjectedProvider } from "../types/window";
import type { Hash } from "viem";

interface JsonRpcResponse {
  result?: unknown;
  error?: { message: string };
}

function createAnvilProvider(): InjectedProvider {
  // As escritas precisam ir ao mesmo nó usado nas leituras, nunca a uma porta local fixa no código.
  const rpcUrl = import.meta.env.VITE_ANVIL_RPC_URL ?? "http://127.0.0.1:8545";
  return {
    request: async <TResult>({ method, params }: {
      method: string;
      params?: unknown;
    }): Promise<TResult> => {
      const response = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
      });
      const body = await response.json() as JsonRpcResponse;
      if (body.error) throw new Error(body.error.message);
      if (!("result" in body)) throw new Error("Anvil RPC response did not contain a result.");
      return body.result as TResult;
    },
    on: () => undefined,
    removeListener: () => undefined
  };
}


describe("integração do Distributor com o Anvil", () => {
  it("lê o estado do Seed, cria uma fatura e informa escritas administrativas rejeitadas", async () => {
    const config = resolveBlockchainConfig(
      import.meta.env.VITE_ANVIL_RPC_URL,
      import.meta.env.VITE_ENERGY_REGISTRY_ADDRESS
    );
    const publicClient = createRegistryPublicClient(config);
    const initial = await loadRegistrySnapshot(publicClient, config);
    expect(initial.meters).toHaveLength(3);
    expect(initial.meters.map((meter) => meter.readings.length)).toEqual([7, 6, 6]);
    // Seed: medidor 1 informa o código publicado, 2 não informa, 3 informa uma build não publicada (leituras recusadas).
    expect(initial.meters.map((meter) => meter.runningFirmwareDivergent)).toEqual([false, false, true]);
    expect(initial.meters[0].runningFirmwareHash).toBe(initial.meters[0].runningFirmware?.firmwareHash);
    expect(meterStatus(initial.meters[2]).issues).toContain("running-firmware-divergent");
    // Seed: 12 faturas históricas pagas (ids 1..12) + 3 pendentes (13..15).
    expect(initial.bills.filter((bill) => bill.paid)).toHaveLength(12);
    // Tarifas do Seed: 81e9 e depois 86e9 wei/Wh (~R$ 0,98 e ~R$ 1,04/kWh na cotação de referência).
    expect(initial.bills.filter((bill) => !bill.paid).map((bill) => bill.amountWei)).toEqual([158_000n * 81_000_000_000n, 184_000n * 86_000_000_000n, 218_000n * 86_000_000_000n]);

    const phases: string[] = [];
    let submittedHash: Hash | undefined;
    const dueDate = BigInt(Math.floor(Date.now() / 1000) + 86400);
    const result = await submitRegistryWrite(
      publicClient,
      config,
      initial.owner,
      createAnvilProvider(),
      { functionName: "createBill", args: [3n, 4n, 5n, dueDate] },
      (phase) => {
        phases.push(phase.phase);
        if ("hash" in phase) submittedHash = phase.hash;
      }
    );
    expect(submittedHash).toMatch(/^0x[0-9a-f]{64}$/i);
    expect(result.hash).toBe(submittedHash);
    expect(result.receipt.status).toBe("success");
    expect(phases).toEqual(["preparing", "awaiting-wallet", "submitted", "confirming"]);

    const afterCreation = await loadRegistrySnapshot(publicClient, config);
    expect(afterCreation.bills).toHaveLength(16);
    expect(afterCreation.bills[15].consumptionWh).toBe(141_000n);
    expect(afterCreation.bills[15].paid).toBe(false);

    await expect(
      submitRegistryWrite(
        publicClient,
        config,
        "0x000000000000000000000000000000000000dEaD",
        createAnvilProvider(),
        { functionName: "setTariff", args: [2n] }
      )
    ).rejects.toThrow();
  });
});
