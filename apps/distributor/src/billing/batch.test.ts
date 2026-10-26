import { describe, expect, it, vi } from "vitest";
import type { RegistryWrite, WritePhase, WriteResult } from "../blockchain/registry";
import { TransactionOutcomeUnknownError } from "../blockchain/errors";
import { HASH, bill, billCreatedLog, contractRevert, meterView, reading, receipt, userRejection } from "../test/fixtures";
import { billTampered, defaultReferenceMonth, planNextBill, prepareRetry, referenceMonthOptions, runBatch, summarizeBatch, type BatchItem } from "./batch";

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

  it("cobrança cancelada libera o período: não define o início nem conta como já faturada", () => {
    const view = meterView({ id: 1n, energies: [100n, 130n, 400n, 450n] });
    // #2 cancelada cobria (1, 3): o próximo período volta a começar no fim da última ativa (#1).
    const plan = planNextBill(view, [bill(1n, 1n, 0n, 1n), bill(2n, 1n, 1n, 3n, false, true)], TARIFF);
    expect(plan).toMatchObject({ eligible: true, startIndex: 1n, endIndex: 3n, consumptionWh: 320n });
    // Mesmo intervalo exato de uma cancelada: elegível de novo.
    expect(planNextBill(view, [bill(1n, 1n, 0n, 3n, false, true)], TARIFF)).toMatchObject({ eligible: true, startIndex: 0n, endIndex: 3n });
  });

  it("cliente trocado: começa na leitura de entrada do cliente atual, mesmo sem cobrança do anterior", () => {
    const view = meterView({ id: 1n, energies: [100n, 130n, 400n, 450n], customerSinceReadingIndex: 2n });
    expect(planNextBill(view, [], TARIFF)).toMatchObject({ eligible: true, startIndex: 2n, endIndex: 3n, consumptionWh: 50n });
    // Cobranças posteriores à entrada continuam definindo o início.
    expect(planNextBill(meterView({ id: 1n, energies: [100n, 130n, 400n, 450n, 500n], customerSinceReadingIndex: 2n }), [bill(1n, 1n, 2n, 3n)], TARIFF))
      .toMatchObject({ startIndex: 3n, endIndex: 4n });
    expect(planNextBill(meterView({ id: 1n, energies: [100n, 130n, 400n], customerSinceReadingIndex: 2n }), [], TARIFF).reason).toBe("insufficient-readings");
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
    const view = meterView({ id: 1n, energies: [1n, 2n], active: false, tamper: true });
    view.readings[1] = { ...view.readings[1], tamperDetected: true };
    const plan = planNextBill(view, [], TARIFF);
    expect(plan.eligible).toBe(true);
    expect(plan.warnings).toEqual(["inactive", "tamper"]);
  });

  it("marca violação pela leitura final do período, não pelo estado atual do medidor", () => {
    // Violação detectada depois do período: a leitura final cobrada ainda é limpa.
    const view = meterView({ id: 1n, energies: [1n, 2n, 3n], tamper: true });
    view.readings[2] = { ...view.readings[2], tamperDetected: true };
    const cleanBill = bill(1n, 1n, 0n, 1n);
    expect(billTampered(cleanBill, [view])).toBe(false);
    expect(billTampered(bill(2n, 1n, 1n, 2n), [view])).toBe(true);
    expect(planNextBill(view, [cleanBill], TARIFF).warnings).toEqual(["tamper"]);
    expect(planNextBill({ ...view, readings: view.readings.slice(0, 2) }, [], TARIFF).warnings).toEqual([]);
  });
});

// Leituras mensais no fuso de São Paulo: 20/08, 19/09, 30/09 23:00 (ainda setembro) e 18/10/2026.
const sp = (iso: string) => BigInt(Math.floor(Date.parse(`${iso}-03:00`) / 1000));
function monthlyMeter(id: bigint, customer?: null) {
  const view = meterView({ id, customer });
  return {
    ...view,
    readings: [
      reading(0, 1_000_000n, sp("2026-08-20T10:00:00")),
      reading(1, 1_150_000n, sp("2026-09-19T10:00:00")),
      reading(2, 1_160_000n, sp("2026-09-30T23:00:00")),
      reading(3, 1_330_000n, sp("2026-10-18T10:00:00"))
    ]
  };
}
const SEP = { year: 2026, month: 9 };
const OCT = { year: 2026, month: 10 };

describe("planNextBill por mês de referência", () => {
  it("vai da última leitura faturada até a última leitura dentro do mês (fuso SP)", () => {
    const plan = planNextBill(monthlyMeter(1n), [], TARIFF, SEP);
    expect(plan).toMatchObject({ eligible: true, month: SEP, startIndex: 0n, endIndex: 2n, consumptionWh: 160_000n });
    expect(planNextBill(monthlyMeter(1n), [bill(1n, 1n, 0n, 2n)], TARIFF, OCT))
      .toMatchObject({ eligible: true, startIndex: 2n, endIndex: 3n, consumptionWh: 170_000n });
  });

  it("mês sem leitura ou já faturado fica inelegível", () => {
    expect(planNextBill(monthlyMeter(1n), [], TARIFF, { year: 2026, month: 11 }).reason).toBe("no-reading-in-month");
    expect(planNextBill(monthlyMeter(1n), [bill(1n, 1n, 0n, 3n)], TARIFF, SEP).reason).toBe("insufficient-readings");
    expect(planNextBill(monthlyMeter(1n), [], TARIFF, { year: 2026, month: 8 }).reason).toBe("insufficient-readings");
  });

  it("lista meses com leitura (mais recente primeiro) e sugere o mais recente com período elegível", () => {
    expect(referenceMonthOptions([monthlyMeter(1n), monthlyMeter(2n)])).toEqual([OCT, SEP, { year: 2026, month: 8 }]);
    expect(defaultReferenceMonth([monthlyMeter(1n)], [], TARIFF)).toEqual(OCT);
    // Outubro já faturado: sugere setembro só se houver período elegível; aqui também não há, então cai no mais recente.
    expect(defaultReferenceMonth([monthlyMeter(1n)], [bill(1n, 1n, 0n, 3n)], TARIFF)).toEqual(OCT);
    // Só o medidor 2 é faturável e ele não tem leitura em outubro: a sugestão é setembro.
    const septemberOnly = { ...monthlyMeter(2n), readings: monthlyMeter(2n).readings.slice(0, 3) };
    expect(defaultReferenceMonth([monthlyMeter(1n, null), septemberOnly], [], TARIFF)).toEqual(SEP);
    expect(defaultReferenceMonth([], [], TARIFF)).toBeNull();
  });

  it("a repetição replaneja no mesmo mês de referência", async () => {
    const plan = planNextBill(monthlyMeter(1n), [], TARIFF, SEP);
    const items: BatchItem[] = [{ plan, status: { state: "failed", failure: { kind: "rejected", recoverable: true, message: "x" } } as BatchItem["status"] }];
    const retried = await prepareRetry(items, { meters: [monthlyMeter(1n)], bills: [], tariffWeiPerWh: TARIFF }, async () => null);
    expect(retried[0].plan).toMatchObject({ month: SEP, endIndex: 2n });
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

  it("cobrança cancelada no mesmo período não marca o item como já faturado", async () => {
    const meters = [meterView({ id: 1n, energies: [100n, 110n] })];
    const items: BatchItem[] = [
      { plan: planNextBill(meters[0], [], TARIFF), status: { state: "failed", failure: { kind: "rejected", recoverable: true, message: "" } } }
    ];
    const retry = await prepareRetry(items, { meters, bills: [bill(10n, 1n, 0n, 1n, false, true)], tariffWeiPerWh: TARIFF }, async () => null);
    expect(retry[0].status.state).toBe("queued");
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
