import type { CustomerMeterView } from "../blockchain/registry";

type PendingView = Pick<CustomerMeterView, "firmwareProposal" | "intervalProposal" | "customerChange">;

export function hasCustomerChange(view: Pick<CustomerMeterView, "customerChange">): boolean {
  return !/^0x0+$/.test(view.customerChange.customer);
}

export function hasPendingDecision(view: PendingView): boolean {
  return view.firmwareProposal.version !== 0n || view.intervalProposal.exists || hasCustomerChange(view);
}

export function pendingDecisionCount(meters: readonly PendingView[]): number {
  return meters.reduce((count, view) => count + (view.firmwareProposal.version !== 0n ? 1 : 0) + (view.intervalProposal.exists ? 1 : 0) + (hasCustomerChange(view) ? 1 : 0), 0);
}

// Tempo restante até uma atualização de segurança poder ser aplicada, pelo relógio do registro.
export function timeUntil(target: bigint, now: bigint): string {
  if (target <= now) return "prazo encerrado";
  const remaining = target - now;
  const days = remaining / 86_400n;
  const hours = (remaining % 86_400n) / 3_600n;
  if (days > 0n) return `${days} dia(s)${hours > 0n ? ` e ${hours} h` : ""}`;
  const minutes = (remaining % 3_600n) / 60n;
  return hours > 0n ? `${hours} h e ${minutes} min` : `${minutes > 0n ? minutes : 1n} min`;
}
