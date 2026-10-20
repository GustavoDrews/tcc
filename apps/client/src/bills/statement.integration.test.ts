import { beforeAll, describe, expect, it } from "vitest";
import type { Bill } from "@tcc/types/src/index";
import { createRegistryPublicClient, energyRegistryAbi } from "../blockchain/clients";
import { loadCustomerContext } from "../blockchain/registry";
import { deployRegistry, rpc, type DeployedRegistry } from "../test/anvil";
import { buildStatement } from "./statement";

describe("Segunda via a partir de uma cobrança real no Anvil", () => {
  let chain: DeployedRegistry;
  let publicClient: ReturnType<typeof createRegistryPublicClient>;

  beforeAll(async () => {
    chain = await deployRegistry();
    publicClient = createRegistryPublicClient(chain.config);
    await chain.ownerWrite("registerFirmware", [1n, `0x${"a1".repeat(32)}`, 1n, "Notas de teste"]);
    await chain.ownerWrite("authorizeFirmware", [1n]);
    const meterId = await chain.registerMeter("STATEMENT-1", { firmware: 1n, customer: chain.accounts[1] });
    const now = await chain.blockTimestamp();
    await chain.recordReading(meterId, now - 7_200n, 10_000n, 1n);
    await chain.recordReading(meterId, now - 3_600n, 10_270n, 2n);
    await chain.ownerWrite("setTariff", [150n]);
    await chain.ownerWrite("createBill", [meterId, 0n, 1n, now + 86_400n]);
  });

  it("reproduz exatamente a cobrança on-chain e não gera transação", async () => {
    const customer = chain.accounts[1];
    const context = await loadCustomerContext(publicClient, chain.config, customer);
    const [bill] = context.bills;
    const onChain = await publicClient.readContract({ address: chain.config.registryAddress, abi: energyRegistryAbi, functionName: "getBill", args: [bill.id] }) as Bill;

    const before = {
      block: await publicClient.getBlockNumber(),
      nextBillId: await publicClient.readContract({ address: chain.config.registryAddress, abi: energyRegistryAbi, functionName: "nextBillId" }),
      nonce: await publicClient.getTransactionCount({ address: customer })
    };
    const pending = await rpc<{ pending: Record<string, unknown> }>("txpool_content");

    const statement = buildStatement(bill, context.meters, { registryAddress: chain.config.registryAddress, chainId: 31337 }, await chain.blockTimestamp());

    expect(statement).toMatchObject({
      billId: onChain.id,
      meterId: onChain.meterId,
      customer: onChain.customer,
      periodStart: onChain.periodStart,
      periodEnd: onChain.periodEnd,
      startReadingIndex: onChain.startReadingIndex,
      endReadingIndex: onChain.endReadingIndex,
      consumptionWh: 270n,
      tariffWeiPerWh: 150n,
      amountWei: 40_500n,
      dueDate: onChain.dueDate,
      createdAt: onChain.createdAt,
      paid: false,
      state: "pending",
      readingsConsistent: true
    });
    expect(statement.startReading?.dataHash).toBe(context.meters[0].readings[0].dataHash);

    expect(await publicClient.getBlockNumber()).toBe(before.block);
    expect(await publicClient.readContract({ address: chain.config.registryAddress, abi: energyRegistryAbi, functionName: "nextBillId" })).toBe(before.nextBillId);
    expect(await publicClient.getTransactionCount({ address: customer })).toBe(before.nonce);
    expect(await rpc<{ pending: Record<string, unknown> }>("txpool_content")).toEqual(pending);
  });
});
