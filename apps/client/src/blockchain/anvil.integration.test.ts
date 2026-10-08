import { describe, expect, it } from "vitest";
import type { Hash } from "viem";
import { createRegistryPublicClient, energyRegistryAbi } from "./clients";
import { resolveBlockchainConfig } from "./config";
import { consumptionSegments, canOfferPayment } from "./customer";
import { assertRegistryDeployed, loadCustomerContext, submitBillPayment } from "./registry";
import type { InjectedProvider } from "../types/window";

// Contas públicas padrão do Anvil (índices 1–4), usadas somente neste teste local.
const CLIENT_A = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const CLIENT_B = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const CLIENT_C = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const NO_METER = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";

interface JsonRpcResponse {
  result?: unknown;
  error?: { message: string };
}

function createAnvilProvider(): InjectedProvider {
  return {
    request: async <TResult>({ method, params }: { method: string; params?: unknown }): Promise<TResult> => {
      const response = await fetch(import.meta.env.VITE_ANVIL_RPC_URL ?? "http://127.0.0.1:8545", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
      });
      const body = await response.json() as JsonRpcResponse;
      if (body.error) throw new Error(body.error.message);
      return body.result as TResult;
    },
    on: () => undefined,
    removeListener: () => undefined
  };
}

const runIntegration = import.meta.env.VITE_CLIENT_INTEGRATION === "1";

function setup() {
  const config = resolveBlockchainConfig(
    import.meta.env.VITE_ANVIL_RPC_URL,
    import.meta.env.VITE_ENERGY_REGISTRY_ADDRESS
  );
  return { config, publicClient: createRegistryPublicClient(config) };
}

describe("Anvil client integration (seed scenario)", () => {
  (runIntegration ? it : it.skip)("resolves meters, bills and consumption per wallet from the contract", async () => {
    const { config, publicClient } = setup();
    const a = await loadCustomerContext(publicClient, config, CLIENT_A);
    const b = await loadCustomerContext(publicClient, config, CLIENT_B);
    const c = await loadCustomerContext(publicClient, config, CLIENT_C);

    expect(a.meters.map((m) => m.meter.id)).toEqual([1n]);
    expect(b.meters.map((m) => m.meter.id)).toEqual([2n]);
    expect(c.meters.map((m) => m.meter.id)).toEqual([3n]);

    expect(a.bills.map((bill) => bill.id)).toEqual([1n, 2n]);
    expect(a.bills.map((bill) => bill.consumptionWh)).toEqual([130n, 270n]);
    expect(a.bills.map((bill) => bill.amountWei)).toEqual([13000n, 40500n]);
    expect(a.bills.every((bill) => bill.customer.toLowerCase() === CLIENT_A.toLowerCase())).toBe(true);
    expect(b.bills.map((bill) => bill.id)).toEqual([3n]);
    expect(c.bills).toEqual([]);

    expect(consumptionSegments(a.meters[0].readings).map((s) => s.consumptionWh)).toEqual([130n, 270n]);
    expect(consumptionSegments(c.meters[0].readings).map((s) => s.consumptionWh)).toEqual([250n]);

    const stranger = await loadCustomerContext(publicClient, config, NO_METER);
    expect(stranger.meters).toEqual([]);
    expect(stranger.bills).toEqual([]);
  });

  (runIntegration ? it : it.skip)("pays Bill #1 with exact ETH and reports it as paid", async () => {
    const { config, publicClient } = setup();
    const before = await loadCustomerContext(publicClient, config, CLIENT_A);
    const bill = before.bills.find((entry) => entry.id === 1n);
    if (!bill || bill.paid) return; // já pago em uma execução anterior neste Anvil

    expect(canOfferPayment(bill, { address: CLIENT_A, chainId: 31337 }, 31337)).toBe(true);
    const owner = await publicClient.readContract({
      address: config.registryAddress,
      abi: (await import("./clients")).energyRegistryAbi,
      functionName: "owner"
    }) as `0x${string}`;
    const ownerBefore = await publicClient.getBalance({ address: owner });

    let submitted: Hash | undefined;
    const result = await submitBillPayment(
      publicClient, config, CLIENT_A, createAnvilProvider(), 1n,
      (hash) => { submitted = hash; }, () => undefined
    );
    expect(result.hash).toBe(submitted);
    expect(result.billPaidEventFound).toBe(true);
    expect(await publicClient.getBalance({ address: owner })).toBe(ownerBefore + bill.amountWei);

    const after = await loadCustomerContext(publicClient, config, CLIENT_A);
    expect(after.bills.find((entry) => entry.id === 1n)?.paid).toBe(true);
    expect(canOfferPayment(after.bills[0], { address: CLIENT_A, chainId: 31337 }, 31337)).toBe(false);
    await expect(
      submitBillPayment(publicClient, config, CLIENT_A, createAnvilProvider(), 1n, () => undefined, () => undefined)
    ).rejects.toThrow("já está paga");
    await expect(
      submitBillPayment(publicClient, config, CLIENT_B, createAnvilProvider(), 2n, () => undefined, () => undefined)
    ).rejects.toThrow("não pertence");
  });
  // Chama payBill direto no contrato (sem pré-checks do cliente) para provar que o contrato é a autoridade.
  async function simulatePay(billId: bigint, account: string, value: bigint) {
    const { config, publicClient } = setup();
    return publicClient.simulateContract({
      address: config.registryAddress,
      abi: energyRegistryAbi,
      functionName: "payBill",
      args: [billId],
      value,
      account: account as `0x${string}`
    });
  }

  (runIntegration ? it : it.skip)("contract rejects wrong payer, wrong amount and double payment", async () => {
    await expect(simulatePay(2n, CLIENT_B, 40500n)).rejects.toThrow(/NotBillCustomer/);
    await expect(simulatePay(2n, CLIENT_A, 40499n)).rejects.toThrow(/IncorrectPaymentAmount/);
    await expect(simulatePay(2n, CLIENT_A, 40501n)).rejects.toThrow(/IncorrectPaymentAmount/);
    await expect(simulatePay(1n, CLIENT_A, 13000n)).rejects.toThrow(/BillAlreadyPaid/);
    const { config, publicClient } = setup();
    const a = await loadCustomerContext(publicClient, config, CLIENT_A);
    expect(a.bills.find((bill) => bill.id === 2n)?.paid).toBe(false);
  });

  (runIntegration ? it : it.skip)("exposes full readings, historical tariffs and exact bigint amounts", async () => {
    const { config, publicClient } = setup();
    const a = await loadCustomerContext(publicClient, config, CLIENT_A);
    const b = await loadCustomerContext(publicClient, config, CLIENT_B);
    const c = await loadCustomerContext(publicClient, config, CLIENT_C);
    expect(a.meters[0].readings.map((r) => r.energyWh)).toEqual([10000n, 10130n, 10400n]);
    expect(b.meters[0].readings.map((r) => r.energyWh)).toEqual([50000n, 50180n]);
    expect(c.meters[0].readings.map((r) => r.energyWh)).toEqual([20000n, 20250n]);
    console.log("reading sample", JSON.stringify(a.meters[0].readings[0], (_k, v) => typeof v === "bigint" ? v.toString() : v));
    expect(a.bills.map((bill) => bill.tariffWeiPerWh)).toEqual([100n, 150n]);
    expect(b.bills.map((bill) => [bill.id, bill.consumptionWh, bill.tariffWeiPerWh, bill.amountWei, bill.paid]))
      .toEqual([[3n, 180n, 150n, 27000n, false]]);
    expect(a.meters.every((m) => m.meter.active)).toBe(true);
    for (const wallet of [CLIENT_A, CLIENT_B, CLIENT_C, CLIENT_A]) {
      const ctx = await loadCustomerContext(publicClient, config, wallet as `0x${string}`);
      expect(ctx.account).toBe(wallet);
      expect(ctx.bills.every((bill) => bill.customer.toLowerCase() === wallet.toLowerCase())).toBe(true);
    }
  });

  (runIntegration ? it : it.skip)("reports a missing registry and a wrong network", async () => {
    const { config, publicClient } = setup();
    await expect(assertRegistryDeployed(publicClient, { ...config, registryAddress: NO_METER }))
      .rejects.toThrow("EnergyRegistry não encontrado");
    await expect(assertRegistryDeployed(publicClient, { ...config, chainId: 1 as never })).rejects.toThrow("Chain ID");
  });
});
