import type { CustomerMeterView } from "../blockchain/registry";

export function hasCustomerChange(view: Pick<CustomerMeterView, "customerChange">): boolean {
  return !/^0x0+$/.test(view.customerChange.customer);
}

export function pendingTransferCount(meters: readonly Pick<CustomerMeterView, "customerChange">[]): number {
  return meters.filter(hasCustomerChange).length;
}

// Tempo restante até o fim do aviso de uma transferência, pelo relógio do registro.
export function timeUntil(target: bigint, now: bigint): string {
  if (target <= now) return "prazo encerrado";
  const remaining = target - now;
  const days = remaining / 86_400n;
  const hours = (remaining % 86_400n) / 3_600n;
  if (days > 0n) return `${days} ${days === 1n ? "dia" : "dias"}${hours > 0n ? ` e ${hours} h` : ""}`;
  const minutes = (remaining % 3_600n) / 60n;
  return hours > 0n ? `${hours} h e ${minutes} min` : `${minutes > 0n ? minutes : 1n} min`;
}
