import type { Tone } from "./components/primitives";

export type BillState = "paid" | "pending" | "overdue";

// "Vencida" é derivado na interface (dueDate < agora); o contrato só registra paid/paidAt e continua aceitando o pagamento.
export function billState(bill: { paid: boolean; dueDate: bigint }, nowSeconds: bigint): BillState {
  if (bill.paid) return "paid";
  return bill.dueDate < nowSeconds ? "overdue" : "pending";
}

export const billStateLabels: Record<BillState, { label: string; tone: Tone }> = {
  paid: { label: "Paga", tone: "success" },
  pending: { label: "Em aberto", tone: "info" },
  overdue: { label: "Vencida", tone: "danger" }
};

export function nowSeconds(): bigint {
  return BigInt(Math.floor(Date.now() / 1000));
}
