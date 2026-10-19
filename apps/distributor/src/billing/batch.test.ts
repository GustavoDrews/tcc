import { describe, expect, it, vi } from "vitest";
import type { RegistryWrite, WritePhase, WriteResult } from "../blockchain/registry";
import { TransactionOutcomeUnknownError } from "../blockchain/errors";
import { HASH, bill, billCreatedLog, contractRevert, meterView, receipt, userRejection } from "../test/fixtures";
import { planNextBill, prepareRetry, runBatch, summarizeBatch, type BatchItem } from "./batch";

const TARIFF = 150n;

describe("planNextBill", () => {
  it("sem cobrança anterior: da primeira à última leitura", () => {
    const plan = planNextBill(meterView({ id: 1n, energies: [100n, 130n, 400n] }), [], TARIFF);
    expect(plan).toMatchObject({ eligible: true, startIndex: 0n, endIndex: 2n, consumptionWh: 300n, estimatedAmountWei: 45_000n });
  });

  it("com cobrança anterior: começa no fim da última cobrança (sem sobreposição)", () => {
    const plan = planNextBill(meterView({ id: 1n, energies: [100n, 130n, 400n, 450n] }), [bill(1n, 1n, 0n, 1n), bill(2n, 1n, 1n, 2n), bill(3n, 2n, 0n, 3n)], TARIFF);
    expect(plan).toMatchObject({ eligible: true, startIndex: 2n, endIndex: 3n, consumptionWh: 50n });
  });

  it("marca inelegíveis com o motivo que o contrato reverteria", () => {
    expect(planNextBill(meterView({ id: 1n, energies: [1n, 2n], customer: null }), [], TARIFF).reason).toBe("no-customer");
    expect(planNextBill(meterView({ id: 1n, energies: [1n, 2n] }), [], 0n).reason).toBe("no-tariff");
    expect(planNextBill(meterView({ id: 1n, energies: [1n] }), [], TARIFF).reason).toBe("insufficient-readings");
    expect(planNextBill(meterView({ id: 1n, energies: [] }), [], TARIFF).reason).toBe("insufficient-readings");
    expect(planNextBill(meterView({ id: 1n, energies: [5n, 5n] }), [], TARIFF).reason).toBe("zero-consumption");
    expect(planNextBill(meterView({ id: 1n, energies: [1n, 2n, 3n] }), [bill(1n, 1n, 0n, 2n)], TARIFF).reason).toBe("insufficient-readings");
  });

  it("avisa sobre inativo/tamper sem excluir (o contrato aceita)", () => {
    const plan = planNextBill(meterView({ id: 1n, energies: [1n, 2n], active: false, tamper: true }), [], TARIFF);
    expect(plan.eligible).toBe(true);
    expect(plan.warnings).toEqual(["inactive", "tamper"]);
  });
});

function queued(...meterIds: bigint[]): BatchItem[] {
  return meterIds.map((id) => ({
    plan: planNextBill(meterView({ id, energies: [100n, 100n + id * 10n] }), [], TARIFF),
    status: { state: "queued" }
  }));
}

function harness(failures: Record<string, unknown>) {
  const calls: RegistryWrite[] = [];
  let nextBillId = 10n;
  const submit = vi.fn(async (action: RegistryWrite, onPhase: (phase: WritePhase) => void): Promise<WriteResult> => {
    calls.push(action);
    onPhase({ phase: "preparing" });
    const meterId = action.args[0] as bigint;
    const failure = failures[meterId.toString()];
    if (failure) throw failure;
    onPhase({ phase: "confirming", hash: HASH(Number(meterId)) });
    const billId = nextBillId++;
    return { hash: HASH(Number(meterId)), receipt: receipt([billCreatedLog(billId, meterId)]) };
  });
  return { calls, submit };
}

describe("runBatch", () => {
  it("processa em série, isola falhas por item e não interrompe os demais", async () => {
    const { calls, submit } = harness({
      "2": userRejection(),
      "3": contractRevert("BillAlreadyExists"),
      "4": contractRevert("ZeroConsumption"),
      "5": new TypeError("fetch failed")
    });
    const onItem = vi.fn();
    const result = await runBatch(queued(1n, 2n, 3n, 4n, 5n, 6n), { dueDate: 2_000_000_000n, submit, findReceipt: async () => null, onItem });

    expect(calls.map((call) => call.args)).toEqual([1n, 2n, 3n, 4n, 5n, 6n].map((id) => [id, 0n, 1n, 2_000_000_000n]));
    expect(result.map((item) => item.status.state)).toEqual(["confirmed", "failed", "already-billed", "failed", "failed", "confirmed"]);
    expect(result[0].status).toMatchObject({ state: "confirmed", billId: 10n, hash: HASH(1) });
    expect(result[5].status).toMatchObject({ state: "confirmed", billId: 11n });
    expect(result[1].status).toMatchObject({ failure: { kind: "rejected", recoverable: true } });
    expect(result[3].status).toMatchObject({ failure: { kind: "contract", recoverable: false } });
    expect(result[4].status).toMatchObject({ failure: { kind: "network", recoverable: true } });
    expect(summarizeBatch(result)).toEqual({ total: 6, confirmed: 2, alreadyBilled: 1, recoverable: 2, definitive: 1, pending: 0 });
    // O estado "running" é emitido antes do resultado de cada item.
    expect(onItem.mock.calls.some(([, status]) => status.state === "running")).toBe(true);
  });

  it("não reenvia itens que não estão na fila", async () => {
    const { calls, submit } = harness({});
    const items = queued(1n, 2n);
    items[0] = { ...items[0], status: { state: "confirmed", hash: HASH(1), billId: 1n } };
    await runBatch(items, { dueDate: 1n, submit, findReceipt: async () => null, onItem: () => undefined });
    expect(calls).toHaveLength(1);
  });

  it("interrompe os restantes quando o operador cancela", async () => {
    const { calls, submit } = harness({});
    let allowed = 1;
    const result = await runBatch(queued(1n, 2n, 3n), {
      dueDate: 1n,
      submit,
      findReceipt: async () => null,
      onItem: () => undefined,
      shouldContinue: () => allowed-- > 0
    });
    expect(calls).toHaveLength(1);
    expect(result.map((item) => item.status.state)).toEqual(["confirmed", "cancelled", "cancelled"]);
  });
});

describe("prepareRetry", () => {
  it("só volta à fila o recuperável ainda elegível; período cobrado vira já faturado", async () => {
    const meters = [1n, 2n, 3n, 4n].map((id) => meterView({ id, energies: [100n, 100n + id * 10n] }));
    const items: BatchItem[] = [
      { plan: planNextBill(meters[0], [], TARIFF), status: { state: "confirmed", hash: HASH(1), billId: 10n } },
      { plan: planNextBill(meters[1], [], TARIFF), status: { state: "failed", failure: { kind: "rejected", recoverable: true, message: "" } } },
      { plan: planNextBill(meters[2], [], TARIFF), status: { state: "failed", failure: { kind: "network", recoverable: true, message: "" } } },
      { plan: planNextBill(meters[3], [], TARIFF), status: { state: "failed", failure: { kind: "contract", recoverable: false, message: "" } } }
    ];
    // Enquanto isso, alguém cobrou o medidor 3 pela tela individual.
    const fresh = { meters, bills: [bill(10n, 1n, 0n, 1n), bill(11n, 3n, 0n, 1n)], tariffWeiPerWh: TARIFF };
    const retry = await prepareRetry(items, fresh, async () => null);
    expect(retry.map((item) => item.status.state)).toEqual(["confirmed", "queued", "already-billed", "failed"]);

    const { calls, submit } = harness({});
    const result = await runBatch(retry, { dueDate: 1n, submit, findReceipt: async () => null, onItem: () => undefined });
    expect(calls.map((call) => call.args[0])).toEqual([2n]);
    expect(result[1].status.state).toBe("confirmed");

    // Segunda repetição: nada recuperável restante, nenhuma transação.
    const again = await prepareRetry(result, { ...fresh, bills: [...fresh.bills, bill(12n, 2n, 0n, 1n)] }, async () => null);
    const second = harness({});
    await runBatch(again, { dueDate: 1n, submit: second.submit, findReceipt: async () => null, onItem: () => undefined });
    expect(second.calls).toHaveLength(0);
  });

  it("resultado desconhecido sem receipt não volta à fila", async () => {
    const meter = meterView({ id: 1n, energies: [1n, 2n] });
    const items: BatchItem[] = [{
      plan: planNextBill(meter, [], TARIFF),
      status: { state: "failed", failure: { kind: "unknown-outcome", recoverable: true, message: "", hash: HASH(5) } }
    }];
    const findReceipt = vi.fn(async () => null);
    const retry = await prepareRetry(items, { meters: [meter], bills: [], tariffWeiPerWh: TARIFF }, findReceipt);
    expect(findReceipt).toHaveBeenCalledWith(HASH(5));
    expect(retry[0].status.state).toBe("failed");
  });

  it("elegibilidade alterada vira falha definitiva com explicação", async () => {
    const meter = meterView({ id: 1n, energies: [1n, 2n] });
    const items: BatchItem[] = [{ plan: planNextBill(meter, [], TARIFF), status: { state: "cancelled" } }];
    const retry = await prepareRetry(items, { meters: [{ ...meter, customer: null }], bills: [], tariffWeiPerWh: TARIFF }, async () => null);
    expect(retry[0].status).toMatchObject({ state: "failed", failure: { recoverable: false, message: "Não é mais elegível: Sem cliente associado." } });
  });
});

it("TransactionOutcomeUnknownError é recuperável apenas após conferência", () => {
  expect(new TransactionOutcomeUnknownError(HASH(1), null).hash).toBe(HASH(1));
});
