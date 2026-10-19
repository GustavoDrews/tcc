import type { Address, Hash } from "viem";
import type { Bill, EnergyReading } from "@tcc/types/src/index";
import { classifyFailure, type ClassifiedFailure } from "../blockchain/errors";
import { createdBillId, type MeterView, type RegistryWrite, type WritePhase, type WriteResult } from "../blockchain/registry";

export type Ineligibility =
  | "no-customer"
  | "no-tariff"
  | "insufficient-readings"
  | "counter-decreased"
  | "zero-consumption"
  | "already-billed";

export const ineligibilityLabels: Record<Ineligibility, string> = {
  "no-customer": "Sem cliente associado",
  "no-tariff": "Tarifa não configurada",
  "insufficient-readings": "Sem leitura nova",
  "counter-decreased": "Contador diminuiu",
  "zero-consumption": "Consumo zero",
  "already-billed": "Período já cobrado"
};

export type BillWarning = "inactive" | "tamper";

export interface BillPlan {
  meterId: bigint;
  customer: Address | null;
  startIndex: bigint;
  endIndex: bigint;
  start: EnergyReading | null;
  end: EnergyReading | null;
  consumptionWh: bigint | null;
  // Estimativa com a tarifa vigente; o valor oficial é o gravado pelo contrato em BillCreated.
  estimatedAmountWei: bigint | null;
  eligible: boolean;
  reason?: Ineligibility;
  warnings: BillWarning[];
}

// Próximo período não faturado: da leitura final da última cobrança do medidor até a leitura mais recente.
// Não recalcula a cobrança: só antecipa os reverts de createBill para não pedir assinaturas inúteis.
export function planNextBill(view: MeterView, bills: readonly Bill[], tariffWeiPerWh: bigint): BillPlan {
  const meterBills = bills.filter((bill) => bill.meterId === view.meter.id);
  const startIndex = meterBills.reduce((max, bill) => (bill.endReadingIndex > max ? bill.endReadingIndex : max), 0n);
  const endIndex = BigInt(Math.max(0, view.readings.length - 1));
  const start = view.readings[Number(startIndex)] ?? null;
  const end = view.readings.length > 0 ? view.readings[view.readings.length - 1] : null;
  const warnings: BillWarning[] = [];
  if (!view.meter.active) warnings.push("inactive");
  if (view.meter.tamperDetected) warnings.push("tamper");

  const base = { meterId: view.meter.id, customer: view.customer, startIndex, endIndex, start, end, warnings };
  const ineligible = (reason: Ineligibility, consumptionWh: bigint | null = null): BillPlan =>
    ({ ...base, consumptionWh, estimatedAmountWei: null, eligible: false, reason });

  if (!view.customer) return ineligible("no-customer");
  if (tariffWeiPerWh === 0n) return ineligible("no-tariff");
  if (!start || !end || endIndex <= startIndex) return ineligible("insufficient-readings");
  if (end.energyWh < start.energyWh) return ineligible("counter-decreased");
  const consumptionWh = end.energyWh - start.energyWh;
  if (consumptionWh === 0n) return ineligible("zero-consumption", 0n);
  if (meterBills.some((bill) => bill.startReadingIndex === startIndex && bill.endReadingIndex === endIndex)) {
    return ineligible("already-billed", consumptionWh);
  }
  return { ...base, consumptionWh, estimatedAmountWei: consumptionWh * tariffWeiPerWh, eligible: true };
}

export type ItemStatus =
  | { state: "queued" }
  | { state: "running"; phase: WritePhase["phase"]; hash?: Hash }
  | { state: "confirmed"; hash: Hash; billId: bigint }
  | { state: "already-billed"; note: string }
  | { state: "failed"; failure: ClassifiedFailure }
  | { state: "cancelled" };

export interface BatchItem {
  plan: BillPlan;
  status: ItemStatus;
}

export function batchKey(plan: Pick<BillPlan, "meterId">): string {
  return plan.meterId.toString();
}

export function isRetryable(item: BatchItem): boolean {
  return item.status.state === "cancelled" || (item.status.state === "failed" && item.status.failure.recoverable);
}

export interface BatchSummary {
  total: number;
  confirmed: number;
  alreadyBilled: number;
  recoverable: number;
  definitive: number;
  pending: number;
}

export function summarizeBatch(items: readonly BatchItem[]): BatchSummary {
  const summary: BatchSummary = { total: items.length, confirmed: 0, alreadyBilled: 0, recoverable: 0, definitive: 0, pending: 0 };
  for (const item of items) {
    if (item.status.state === "confirmed") summary.confirmed += 1;
    else if (item.status.state === "already-billed") summary.alreadyBilled += 1;
    else if (isRetryable(item)) summary.recoverable += 1;
    else if (item.status.state === "failed") summary.definitive += 1;
    else summary.pending += 1;
  }
  return summary;
}

export interface BatchDeps {
  dueDate: bigint;
  submit: (action: RegistryWrite, onPhase: (phase: WritePhase) => void) => Promise<WriteResult>;
  findReceipt: (hash: Hash) => Promise<WriteResult["receipt"] | null>;
  onItem: (key: string, status: ItemStatus) => void;
  // Permite ao operador interromper os itens restantes; o item em andamento termina normalmente.
  shouldContinue?: () => boolean;
}

// Uma transação independente por medidor, em série (uma aprovação de carteira por vez, sem simular atomicidade).
// A falha de um item é registrada nele e o lote segue para o próximo.
export async function runBatch(items: readonly BatchItem[], deps: BatchDeps): Promise<BatchItem[]> {
  const results = items.map((item) => ({ ...item }));
  for (const item of results) {
    if (item.status.state !== "queued") continue;
    const key = batchKey(item.plan);
    const set = (status: ItemStatus) => {
      item.status = status;
      deps.onItem(key, status);
    };
    if (deps.shouldContinue && !deps.shouldContinue()) {
      set({ state: "cancelled" });
      continue;
    }
    try {
      const result = await deps.submit(
        { functionName: "createBill", args: [item.plan.meterId, item.plan.startIndex, item.plan.endIndex, deps.dueDate] },
        (phase) => set({ state: "running", phase: phase.phase, ...("hash" in phase ? { hash: phase.hash } : {}) })
      );
      set({ state: "confirmed", hash: result.hash, billId: createdBillId(result.receipt) });
    } catch (error) {
      const failure = classifyFailure(error);
      set(failure.errorName === "BillAlreadyExists"
        ? { state: "already-billed", note: "O contrato informou que este período já foi cobrado (BillAlreadyExists)." }
        : { state: "failed", failure });
    }
  }
  return results;
}

// Prepara a repetição apenas dos itens recuperáveis, reavaliando a elegibilidade com dados recém-lidos.
// Itens com resultado desconhecido só voltam à fila se o hash anterior comprovadamente não entrou.
export async function prepareRetry(
  items: readonly BatchItem[],
  fresh: { meters: readonly MeterView[]; bills: readonly Bill[]; tariffWeiPerWh: bigint },
  findReceipt: BatchDeps["findReceipt"]
): Promise<BatchItem[]> {
  return Promise.all(items.map(async (item): Promise<BatchItem> => {
    if (!isRetryable(item)) return item;
    const { plan } = item;
    const sameBill = fresh.bills.find((bill) =>
      bill.meterId === plan.meterId && bill.startReadingIndex === plan.startIndex && bill.endReadingIndex === plan.endIndex);
    if (sameBill) {
      return { plan, status: { state: "already-billed", note: `Cobrança #${sameBill.id} já existe para este período.` } };
    }
    if (item.status.state === "failed" && item.status.failure.kind === "unknown-outcome" && item.status.failure.hash) {
      const receipt = await findReceipt(item.status.failure.hash);
      if (receipt === null) return item; // ainda sem resposta do nó: reenviar poderia duplicar
    }
    const view = fresh.meters.find((entry) => entry.meter.id === plan.meterId);
    const replanned = view ? planNextBill(view, fresh.bills, fresh.tariffWeiPerWh) : null;
    if (!replanned?.eligible || replanned.startIndex !== plan.startIndex || replanned.endIndex !== plan.endIndex) {
      return {
        plan,
        status: {
          state: "failed",
          failure: {
            kind: "other",
            recoverable: false,
            message: replanned?.reason
              ? `Não é mais elegível: ${ineligibilityLabels[replanned.reason]}.`
              : "O período elegível mudou desde a prévia; revise e gere um novo lote."
          }
        }
      };
    }
    return { plan: replanned, status: { state: "queued" } };
  }));
}
