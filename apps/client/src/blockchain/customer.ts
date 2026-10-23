import type { Bill, EnergyReading } from "@tcc/types/src/index";
import { isBillOpen } from "@tcc/ui";
import type { Address } from "viem";
import { getConsumptionWh } from "./config";
import type { ConnectedWallet } from "./wallet";

export interface ConsumptionSegment {
  fromIndex: number;
  toIndex: number;
  from: EnergyReading;
  to: EnergyReading;
  // null quando o contador diminuiu (reset do acumulador); o delta não é inventado.
  consumptionWh: bigint | null;
}

export interface BillSummary {
  pendingCount: number;
  paidCount: number;
  pendingTotalWei: bigint;
  paidTotalWei: bigint;
}

export function sameAddress(a: string | undefined | null, b: string | undefined | null): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}

export function selectMeterIdsForCustomer(
  assignments: ReadonlyArray<{ meterId: bigint; customer: string }>,
  wallet: Address
): bigint[] {
  return assignments.filter((entry) => sameAddress(entry.customer, wallet)).map((entry) => entry.meterId);
}

export function selectBillsForCustomer(bills: readonly Bill[], wallet: Address): Bill[] {
  return bills.filter((bill) => sameAddress(bill.customer, wallet));
}

/** Consumo entre leituras consecutivas; um segmento com contador decrescente fica com `consumptionWh = null`. */
export function consumptionSegments(readings: readonly EnergyReading[]): ConsumptionSegment[] {
  const segments: ConsumptionSegment[] = [];
  for (let index = 1; index < readings.length; index += 1) {
    const from = readings[index - 1];
    const to = readings[index];
    let consumptionWh: bigint | null;
    try {
      consumptionWh = getConsumptionWh(from.energyWh, to.energyWh);
    } catch {
      consumptionWh = null;
    }
    segments.push({ fromIndex: index - 1, toIndex: index, from, to, consumptionWh });
  }
  return segments;
}

export function totalConsumptionWh(segments: readonly ConsumptionSegment[]): bigint {
  return segments.reduce((total, segment) => total + (segment.consumptionWh ?? 0n), 0n);
}

export function summarizeBills(bills: readonly Bill[]): BillSummary {
  const summary: BillSummary = { pendingCount: 0, paidCount: 0, pendingTotalWei: 0n, paidTotalWei: 0n };
  for (const bill of bills) {
    // Cancelada pela distribuidora: não é dívida nem pagamento; aparece só no histórico.
    if (bill.cancelled) continue;
    if (bill.paid) {
      summary.paidCount += 1;
      summary.paidTotalWei += bill.amountWei;
    } else {
      summary.pendingCount += 1;
      summary.pendingTotalWei += bill.amountWei;
    }
  }
  return summary;
}

// Apenas habilita/desabilita o botão; o contrato continua sendo a autoridade do pagamento.
export function canOfferPayment(bill: Bill, wallet: ConnectedWallet | null, chainId: number): boolean {
  return Boolean(
    wallet && wallet.chainId === chainId && isBillOpen(bill) && sameAddress(bill.customer, wallet.address)
  );
}
