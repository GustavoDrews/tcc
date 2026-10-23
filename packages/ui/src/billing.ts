import type { Tone } from "./components/primitives";

export type BillState = "cancelled" | "paid" | "pending" | "overdue";

// "Vencida" é derivado na interface (dueDate < agora); o contrato só registra paid/paidAt e continua aceitando o pagamento.
// Cancelada é estado final on-chain: não pode ser paga e não conta como pendência.
export function billState(bill: { paid: boolean; cancelled: boolean; dueDate: bigint }, nowSeconds: bigint): BillState {
  if (bill.cancelled) return "cancelled";
  if (bill.paid) return "paid";
  return bill.dueDate < nowSeconds ? "overdue" : "pending";
}

export const billStateLabels: Record<BillState, { label: string; tone: Tone }> = {
  cancelled: { label: "Cancelada", tone: "neutral" },
  paid: { label: "Paga", tone: "success" },
  pending: { label: "Em aberto", tone: "info" },
  overdue: { label: "Vencida", tone: "danger" }
};

// Cobrança que ainda espera pagamento (em aberto ou vencida); canceladas e pagas ficam de fora.
export function isBillOpen(bill: { paid: boolean; cancelled: boolean }): boolean {
  return !bill.paid && !bill.cancelled;
}

export function nowSeconds(): bigint {
  return BigInt(Math.floor(Date.now() / 1000));
}
