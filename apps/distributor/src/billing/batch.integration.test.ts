import { beforeAll, describe, expect, it } from "vitest";
import { encodeFunctionData } from "viem";
import type { Bill } from "@tcc/types/src/index";
import { createRegistryPublicClient, energyRegistryAbi } from "../blockchain/clients";
import { TransactionRevertedError, classifyFailure } from "../blockchain/errors";
import { findReceipt, loadRegistrySnapshot, submitRegistryWrite, type RegistryWrite, type WritePhase } from "../blockchain/registry";
import { createAnvilProvider, deployRegistry, rpc, type DeployedRegistry } from "../test/anvil";
import { planNextBill, prepareRetry, runBatch, type BatchItem } from "./batch";

describe("Cobrança em lote contra EnergyRegistry real (Anvil)", () => {
  let chain: DeployedRegistry;
  let publicClient: ReturnType<typeof createRegistryPublicClient>;
  const meterIds: bigint[] = [];

  beforeAll(async () => {
    chain = await deployRegistry();
    publicClient = createRegistryPublicClient(chain.config);
    await chain.ownerWrite("registerFirmware", [1n, `0x${"a1".repeat(32)}`, 1n, "Notas de teste"]);
    await chain.ownerWrite("authorizeFirmware", [1n]);
    await chain.ownerWrite("setTariff", [100n]);
    const customer = chain.accounts[1];
    // 1 e 2 elegíveis, 3 sem cliente, 4 já faturado até a última leitura, 5 elegível (falha forçada).
    meterIds.push(await chain.registerMeter("BATCH-1", { firmware: 1n, customer }));
    meterIds.push(await chain.registerMeter("BATCH-2", { firmware: 1n, customer }));
    meterIds.push(await chain.registerMeter("BATCH-3", { firmware: 1n }));
    meterIds.push(await chain.registerMeter("BATCH-4", { firmware: 1n, customer }));
    meterIds.push(await chain.registerMeter("BATCH-5", { firmware: 1n, customer }));
    const now = await chain.blockTimestamp();
    const energies = [[1000n, 1120n], [5000n, 5300n], [200n, 260n], [700n, 800n], [10n, 50n]];
    for (const [index, meterId] of meterIds.entries()) {
      await chain.recordReading(meterId, now - 7200n, energies[index][0], 1n);
      await chain.recordReading(meterId, now - 3600n, energies[index][1], 2n);
    }
    await chain.ownerWrite("createBill", [meterIds[3], 0n, 1n, now + 86_400n]);
  });

  const nextBillId = () => publicClient.readContract({ address: chain.config.registryAddress, abi: energyRegistryAbi, functionName: "nextBillId" }) as Promise<bigint>;

  function submitWith(provider = createAnvilProvider()) {
    return (action: RegistryWrite, onPhase: (phase: WritePhase) => void) =>
      submitRegistryWrite(publicClient, chain.config, chain.owner, provider, action, onPhase);
  }

  it("cria cobranças reais só para elegíveis, isola a falha de um item e repete sem duplicar", async () => {
    const snapshot = await loadRegistrySnapshot(publicClient, chain.config);
    const plans = snapshot.meters.map((view) => planNextBill(view, snapshot.bills, snapshot.tariffWeiPerWh));
    expect(plans.map((plan) => plan.eligible)).toEqual([true, true, false, false, true]);
    expect(plans[2].reason).toBe("no-customer");
    expect(plans[3].reason).toBe("insufficient-readings");

    const dueDate = (await chain.blockTimestamp()) + 86_400n;
    const queue: BatchItem[] = plans.filter((plan) => plan.eligible).map((plan) => ({ plan, status: { state: "queued" } }));
    // A carteira recusa a 2ª assinatura do lote (medidor 2); 1 e 5 seguem normalmente.
    const provider = createAnvilProvider({ rejectSend: (index) => index === 1 });
    const billsBefore = await nextBillId();
    const first = await runBatch(queue, { dueDate, submit: submitWith(provider), findReceipt: (hash) => findReceipt(publicClient, hash), onItem: () => undefined });

    expect(first.map((item) => item.status.state)).toEqual(["confirmed", "failed", "confirmed"]);
    expect(first[1].status).toMatchObject({ failure: { kind: "rejected", recoverable: true } });
    expect(await nextBillId()).toBe(billsBefore + 2n);

    const afterFirst = await loadRegistrySnapshot(publicClient, chain.config);
    const created = (id: bigint) => afterFirst.bills.find((bill) => bill.id === id) as Bill;
    const confirmed1 = first[0].status as { billId: bigint };
    expect(created(confirmed1.billId)).toMatchObject({ meterId: meterIds[0], consumptionWh: 120n, amountWei: 12_000n, tariffWeiPerWh: 100n, dueDate });
    expect(afterFirst.bills.some((bill) => bill.meterId === meterIds[1])).toBe(false);
    expect(afterFirst.bills.some((bill) => bill.meterId === meterIds[2])).toBe(false);

    const retryQueue = await prepareRetry(first, afterFirst, (hash) => findReceipt(publicClient, hash));
    expect(retryQueue.map((item) => item.status.state)).toEqual(["confirmed", "queued", "confirmed"]);
    const second = await runBatch(retryQueue, { dueDate, submit: submitWith(), findReceipt: (hash) => findReceipt(publicClient, hash), onItem: () => undefined });
    expect(second.map((item) => item.status.state)).toEqual(["confirmed", "confirmed", "confirmed"]);
    expect(await nextBillId()).toBe(billsBefore + 3n);

    // Terceira tentativa: nada recuperável, nenhuma transação nova.
    const afterSecond = await loadRegistrySnapshot(publicClient, chain.config);
    const third = await runBatch(await prepareRetry(second, afterSecond, (hash) => findReceipt(publicClient, hash)), {
      dueDate, submit: submitWith(), findReceipt: (hash) => findReceipt(publicClient, hash), onItem: () => undefined
    });
    expect(third.map((item) => item.status.state)).toEqual(["confirmed", "confirmed", "confirmed"]);
    expect(await nextBillId()).toBe(billsBefore + 3n);
  });

  it("reenvio de período já cobrado vira 'já faturado' (BillAlreadyExists) sem criar cobrança", async () => {
    const snapshot = await loadRegistrySnapshot(publicClient, chain.config);
    const view = snapshot.meters.find((entry) => entry.meter.id === meterIds[0])!;
    // Plano antigo (antes da cobrança) reenviado por engano.
    const stale: BatchItem[] = [{ plan: planNextBill(view, [], snapshot.tariffWeiPerWh), status: { state: "queued" } }];
    const before = await nextBillId();
    const result = await runBatch(stale, { dueDate: (await chain.blockTimestamp()) + 86_400n, submit: submitWith(), findReceipt: (hash) => findReceipt(publicClient, hash), onItem: () => undefined });
    expect(result[0].status.state).toBe("already-billed");
    expect(await nextBillId()).toBe(before);
  });

  it("transação incluída em bloco mas revertida é reportada como revertida, com hash", async () => {
    const snapshot = await loadRegistrySnapshot(publicClient, chain.config);
    const view = snapshot.meters.find((entry) => entry.meter.id === meterIds[2])!;
    await chain.ownerWrite("setMeterCustomer", [view.meter.id, chain.accounts[1]]);
    const dueDate = (await chain.blockTimestamp()) + 86_400n;
    const args = [view.meter.id, 0n, 1n, dueDate] as const;

    // Sem automine: a primeira createBill fica pendente; a segunda (mesmo par) passa na simulação contra o bloco
    // atual e só reverte quando as duas entram no mesmo bloco.
    await rpc("evm_setAutomine", [false]);
    try {
      await rpc("eth_sendTransaction", [{
        from: chain.owner,
        to: chain.config.registryAddress,
        data: encodeFunctionData({ abi: energyRegistryAbi, functionName: "createBill", args }),
        gas: "0x100000"
      }]);
      const outcome = submitRegistryWrite(publicClient, chain.config, chain.owner, createAnvilProvider(), { functionName: "createBill", args }, (phase) => {
        if (phase.phase === "submitted") void rpc("evm_mine");
      });
      const error = await outcome.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(TransactionRevertedError);
      expect(classifyFailure(error)).toMatchObject({ kind: "reverted", recoverable: false });
      const receipt = await findReceipt(publicClient, (error as TransactionRevertedError).hash);
      expect(receipt?.status).toBe("reverted");
    } finally {
      await rpc("evm_setAutomine", [true]);
    }
  });
});
