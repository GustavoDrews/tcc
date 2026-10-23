import { beforeAll, describe, expect, it } from "vitest";
import { canOfferPayment, summarizeBills } from "../blockchain/customer";
import { createRegistryPublicClient } from "../blockchain/clients";
import { loadCustomerContext, submitBillPayment } from "../blockchain/registry";
import { createAnvilProvider, deployRegistry, type DeployedRegistry } from "../test/anvil";

describe("Cliente: cobrança cancelada pela distribuidora no Anvil", () => {
  let chain: DeployedRegistry;
  let publicClient: ReturnType<typeof createRegistryPublicClient>;
  let customer: `0x${string}`;

  beforeAll(async () => {
    chain = await deployRegistry();
    publicClient = createRegistryPublicClient(chain.config);
    customer = chain.accounts[1];
    await chain.ownerWrite("registerFirmware", [1n, `0x${"a1".repeat(32)}`, 1n, "Notas de teste"]);
    await chain.ownerWrite("authorizeFirmware", [1n]);
    const meterId = await chain.registerMeter("CANCEL-C1", { firmware: 1n, customer });
    const now = await chain.blockTimestamp();
    await chain.recordReading(meterId, now - 7_200n, 10_000n, 1n);
    await chain.recordReading(meterId, now - 3_600n, 10_270n, 2n);
    await chain.ownerWrite("setTariff", [150n]);
    await chain.ownerWrite("createBill", [meterId, 0n, 1n, now + 86_400n]);
    await chain.ownerWrite("cancelBill", [1n, "Tarifa errada"]);
    await chain.ownerWrite("setTariff", [100n]);
    await chain.ownerWrite("createBill", [meterId, 0n, 1n, now + 86_400n]);
  });

  it("mantém a cancelada no histórico, fora do resumo, sem oferecer pagamento; a corrigida é a pendente", async () => {
    const context = await loadCustomerContext(publicClient, chain.config, customer);
    expect(context.bills.map((bill) => [bill.id, bill.cancelled, bill.amountWei])).toEqual([[1n, true, 40_500n], [2n, false, 27_000n]]);
    expect(summarizeBills(context.bills)).toEqual({ pendingCount: 1, paidCount: 0, pendingTotalWei: 27_000n, paidTotalWei: 0n });
    const wallet = { address: customer, chainId: 31337 };
    expect(canOfferPayment(context.bills[0], wallet, 31337)).toBe(false);
    expect(canOfferPayment(context.bills[1], wallet, 31337)).toBe(true);
  });

  it("recusa pagar a cancelada antes de pedir assinatura à carteira", async () => {
    const provider = createAnvilProvider();
    const balanceBefore = await publicClient.getBalance({ address: customer });
    await expect(submitBillPayment(publicClient, chain.config, customer, provider, 1n, () => undefined, () => undefined))
      .rejects.toThrow("Esta cobrança foi cancelada pela distribuidora e não pode ser paga.");
    expect(provider.sends).toBe(0);
    expect(await publicClient.getBalance({ address: customer })).toBe(balanceBefore);
  });
});
