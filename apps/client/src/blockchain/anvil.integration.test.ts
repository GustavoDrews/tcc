import { describe, expect, it } from "vitest";
import { keccak256, stringToHex, type Hash } from "viem";
import { createRegistryPublicClient, energyRegistryAbi } from "./clients";
import { resolveBlockchainConfig } from "./config";
import { consumptionSegments, canOfferPayment } from "./customer";
import { assertRegistryDeployed, findBillPaymentTx, loadCustomerContext, submitBillPayment } from "./registry";
import type { InjectedProvider } from "../types/window";
import { runningCodeStatus } from "../pages/MyMeters";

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


function setup() {
  const config = resolveBlockchainConfig(
    import.meta.env.VITE_ANVIL_RPC_URL,
    import.meta.env.VITE_ENERGY_REGISTRY_ADDRESS
  );
  return { config, publicClient: createRegistryPublicClient(config) };
}

// Tarifas do Seed (wei/Wh): ~R$ 0,98/kWh e ~R$ 1,04/kWh na cotação de referência.
const T1 = 81_000_000_000n;
const T2 = 86_000_000_000n;
const BILL_14 = 184_000n * T2;

describe("integração do Client com o Anvil (cenário do Seed)", () => {
  it("resolve medidores, faturas e consumo por carteira a partir do contrato", async () => {
    const { config, publicClient } = setup();
    const a = await loadCustomerContext(publicClient, config, CLIENT_A);
    const b = await loadCustomerContext(publicClient, config, CLIENT_B);
    const c = await loadCustomerContext(publicClient, config, CLIENT_C);

    expect(a.meters.map((m) => m.meter.id)).toEqual([1n]);
    expect(b.meters.map((m) => m.meter.id)).toEqual([2n]);
    expect(c.meters.map((m) => m.meter.id)).toEqual([3n]);

    // Seed: 4 faturas históricas pagas por medidor (ids 1..12) + pendentes 13, 14 (A) e 15 (B).
    expect(a.bills.map((bill) => bill.id)).toEqual([1n, 2n, 3n, 4n, 13n, 14n]);
    expect(a.bills.map((bill) => bill.consumptionWh)).toEqual([165_000n, 175_000n, 162_000n, 178_000n, 158_000n, 184_000n]);
    expect(a.bills.map((bill) => bill.amountWei)).toEqual([...[165_000n, 175_000n, 162_000n, 178_000n, 158_000n].map((wh) => wh * T1), BILL_14]);
    expect(a.bills.map((bill) => bill.paid)).toEqual([true, true, true, true, false, false]);
    expect(a.bills.every((bill) => bill.customer.toLowerCase() === CLIENT_A.toLowerCase())).toBe(true);
    expect(b.bills.map((bill) => bill.id)).toEqual([5n, 6n, 7n, 8n, 15n]);
    expect(c.bills.map((bill) => bill.id)).toEqual([9n, 10n, 11n, 12n]);
    expect(c.bills.every((bill) => bill.paid)).toBe(true);

    expect(consumptionSegments(a.meters[0].readings).map((s) => s.consumptionWh)).toEqual([165_000n, 175_000n, 162_000n, 178_000n, 158_000n, 184_000n]);
    expect(consumptionSegments(c.meters[0].readings).map((s) => s.consumptionWh)).toEqual([132_000n, 139_000n, 127_000n, 137_000n, 141_000n]);

    const stranger = await loadCustomerContext(publicClient, config, NO_METER);
    expect(stranger.meters).toEqual([]);
    expect(stranger.bills).toEqual([]);
  });

  it("paga a fatura #13 com o ETH exato e a mostra como paga", async () => {
    const { config, publicClient } = setup();
    const before = await loadCustomerContext(publicClient, config, CLIENT_A);
    const bill = before.bills.find((entry) => entry.id === 13n);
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
      publicClient, config, CLIENT_A, createAnvilProvider(), 13n,
      (hash) => { submitted = hash; }, () => undefined
    );
    expect(result.hash).toBe(submitted);
    expect(result.billPaidEventFound).toBe(true);
    expect(await findBillPaymentTx(publicClient, config, 13n)).toBe(result.hash);
    expect(await publicClient.getBalance({ address: owner })).toBe(ownerBefore + bill.amountWei);

    const after = await loadCustomerContext(publicClient, config, CLIENT_A);
    expect(after.bills.find((entry) => entry.id === 13n)?.paid).toBe(true);
    expect(canOfferPayment(after.bills.find((entry) => entry.id === 13n)!, { address: CLIENT_A, chainId: 31337 }, 31337)).toBe(false);
    await expect(
      submitBillPayment(publicClient, config, CLIENT_A, createAnvilProvider(), 13n, () => undefined, () => undefined)
    ).rejects.toThrow("já está paga");
    await expect(
      submitBillPayment(publicClient, config, CLIENT_B, createAnvilProvider(), 14n, () => undefined, () => undefined)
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

  it("o contrato rejeita pagador errado, valor errado e pagamento duplo", async () => {
    await expect(simulatePay(14n, CLIENT_B, BILL_14)).rejects.toThrow(/NotBillCustomer/);
    await expect(simulatePay(14n, CLIENT_A, BILL_14 - 1n)).rejects.toThrow(/IncorrectPaymentAmount/);
    await expect(simulatePay(14n, CLIENT_A, BILL_14 + 1n)).rejects.toThrow(/IncorrectPaymentAmount/);
    await expect(simulatePay(1n, CLIENT_A, 165_000n * T1)).rejects.toThrow(/BillAlreadyPaid/);
    const { config, publicClient } = setup();
    const a = await loadCustomerContext(publicClient, config, CLIENT_A);
    expect(a.bills.find((bill) => bill.id === 14n)?.paid).toBe(false);
  });

  it("expõe leituras completas, tarifas históricas e valores bigint exatos", async () => {
    const { config, publicClient } = setup();
    const a = await loadCustomerContext(publicClient, config, CLIENT_A);
    const b = await loadCustomerContext(publicClient, config, CLIENT_B);
    const c = await loadCustomerContext(publicClient, config, CLIENT_C);
    expect(a.meters[0].readings.map((r) => r.energyWh)).toEqual([1_200_000n, 1_365_000n, 1_540_000n, 1_702_000n, 1_880_000n, 2_038_000n, 2_222_000n]);
    expect(b.meters[0].readings.map((r) => r.energyWh)).toEqual([4_620_000n, 4_835_000n, 5_048_000n, 5_259_000n, 5_470_000n, 5_688_000n]);
    expect(c.meters[0].readings.map((r) => r.energyWh)).toEqual([1_680_000n, 1_812_000n, 1_951_000n, 2_078_000n, 2_215_000n, 2_356_000n]);
    console.log("reading sample", JSON.stringify(a.meters[0].readings[0], (_k, v) => typeof v === "bigint" ? v.toString() : v));
    expect(a.bills.map((bill) => bill.tariffWeiPerWh)).toEqual([T1, T1, T1, T1, T1, T2]);
    expect(b.bills.filter((bill) => !bill.paid).map((bill) => [bill.id, bill.consumptionWh, bill.tariffWeiPerWh, bill.amountWei]))
      .toEqual([[15n, 218_000n, T2, 218_000n * T2]]);
    expect(a.meters.every((m) => m.meter.active)).toBe(true);
    for (const wallet of [CLIENT_A, CLIENT_B, CLIENT_C, CLIENT_A]) {
      const ctx = await loadCustomerContext(publicClient, config, wallet as `0x${string}`);
      expect(ctx.account).toBe(wallet);
      expect(ctx.bills.every((bill) => bill.customer.toLowerCase() === wallet.toLowerCase())).toBe(true);
    }
  });

  it("lê o código do software em execução e a divergência decidida pelo contrato (cenário do Seed)", async () => {
    const { config, publicClient } = setup();
    const [a] = (await loadCustomerContext(publicClient, config, CLIENT_A)).meters;
    const [b] = (await loadCustomerContext(publicClient, config, CLIENT_B)).meters;
    const [c] = (await loadCustomerContext(publicClient, config, CLIENT_C)).meters;
    const published = stringToHex("demo-firmware", { size: 32 });

    expect(a).toMatchObject({ runningFirmwareVersion: 10_000n, runningFirmwareHash: published, runningFirmwareDivergent: false });
    expect(a.runningFirmware?.firmwareHash).toBe(published);
    expect(runningCodeStatus(a)).toBe("match");
    expect(runningCodeStatus(b)).toBe("not-reported");
    expect(c).toMatchObject({ runningFirmwareHash: keccak256(stringToHex("demo-build-nao-publicada")), runningFirmwareDivergent: true });
    expect(runningCodeStatus(c)).toBe("divergent");
  });

  it("informa registry ausente e rede errada", async () => {
    const { config, publicClient } = setup();
    await expect(assertRegistryDeployed(publicClient, { ...config, registryAddress: NO_METER }))
      .rejects.toThrow("Registro não encontrado");
    await expect(assertRegistryDeployed(publicClient, { ...config, chainId: 1 as never })).rejects.toThrow("esperada a rede #1");
  });
});
