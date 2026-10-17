import { describe, expect, it } from "vitest";
import { createRegistryPublicClient } from "./clients";
import { resolveBlockchainConfig } from "./config";
import { loadRegistrySnapshot, submitRegistryWrite } from "./registry";
import type { InjectedProvider } from "../types/window";
import type { Hash } from "viem";

interface JsonRpcResponse {
  result?: unknown;
  error?: { message: string };
}

function createAnvilProvider(): InjectedProvider {
  // Writes must go to the same node the reads use, never to a hard-coded local port.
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


describe("Anvil distributor integration", () => {
  it("reads seeded state, creates a bill and reports rejected admin writes", async () => {
    const config = resolveBlockchainConfig(
      import.meta.env.VITE_ANVIL_RPC_URL,
      import.meta.env.VITE_ENERGY_REGISTRY_ADDRESS
    );
    const publicClient = createRegistryPublicClient(config);
    const initial = await loadRegistrySnapshot(publicClient, config);
    expect(initial.meters).toHaveLength(3);
    expect(initial.meters.map((meter) => meter.readings.length)).toEqual([3, 2, 2]);
    expect(initial.bills.map((bill) => bill.amountWei)).toEqual([13000n, 40500n, 27000n]);
    expect(initial.bills.every((bill) => !bill.paid)).toBe(true);

    let submittedHash: Hash | undefined;
    let confirmed = false;
    const dueDate = BigInt(Math.floor(Date.now() / 1000) + 86400);
    await submitRegistryWrite(
      publicClient,
      config,
      initial.owner,
      createAnvilProvider(),
      { functionName: "createBill", args: [3n, 0n, 1n, dueDate] },
      (hash) => { submittedHash = hash; },
      () => { confirmed = true; }
    );
    expect(submittedHash).toMatch(/^0x[0-9a-f]{64}$/i);
    expect(confirmed).toBe(true);

    const afterCreation = await loadRegistrySnapshot(publicClient, config);
    expect(afterCreation.bills).toHaveLength(4);
    expect(afterCreation.bills[3].consumptionWh).toBe(250n);
    expect(afterCreation.bills[3].paid).toBe(false);

    await expect(
      submitRegistryWrite(
        publicClient,
        config,
        "0x000000000000000000000000000000000000dEaD",
        createAnvilProvider(),
        { functionName: "setTariff", args: [2n] },
        () => undefined,
        () => undefined
      )
    ).rejects.toThrow();
  });
});
