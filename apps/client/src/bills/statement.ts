import type { Bill, EnergyReading } from "@tcc/types/src/index";
import type { Address, Hex } from "viem";
import { billState, type BillState } from "@tcc/ui";
import type { CustomerMeterView } from "../blockchain/registry";

// Segunda via: representação da MESMA cobrança on-chain, montada só com dados já lidos do contrato.
// Não cria transação, não recalcula valores e não altera o período faturado.
export interface BillStatement {
  billId: bigint;
  meterId: bigint;
  deviceId: Hex | null;
  customer: Address;
  periodStart: bigint;
  periodEnd: bigint;
  startReadingIndex: bigint;
  endReadingIndex: bigint;
  // Leituras de borda permitem conferir o consumo: energyWh final − inicial = consumptionWh.
  startReading: EnergyReading | null;
  endReading: EnergyReading | null;
  readingsConsistent: boolean | null;
  // O latch de tamper não volta: leitura final marcada = violação registrada durante ou antes do período.
  tamperDetected: boolean;
  consumptionWh: bigint;
  tariffWeiPerWh: bigint;
  amountWei: bigint;
  dueDate: bigint;
  createdAt: bigint;
  paid: boolean;
  paidAt: bigint | null;
  state: BillState;
  registryAddress: Address;
  chainId: number;
  issuedAt: bigint;
}

export function buildStatement(
  bill: Bill,
  meters: readonly Pick<CustomerMeterView, "meter" | "readings">[],
  network: { registryAddress: Address; chainId: number },
  nowSeconds: bigint
): BillStatement {
  const meter = meters.find((view) => view.meter.id === bill.meterId) ?? null;
  const startReading = meter?.readings[Number(bill.startReadingIndex)] ?? null;
  const endReading = meter?.readings[Number(bill.endReadingIndex)] ?? null;
  return {
    billId: bill.id,
    meterId: bill.meterId,
    deviceId: meter?.meter.deviceId ?? null,
    customer: bill.customer,
    periodStart: bill.periodStart,
    periodEnd: bill.periodEnd,
    startReadingIndex: bill.startReadingIndex,
    endReadingIndex: bill.endReadingIndex,
    startReading,
    endReading,
    readingsConsistent: startReading && endReading ? endReading.energyWh - startReading.energyWh === bill.consumptionWh : null,
    tamperDetected: endReading?.tamperDetected === true,
    consumptionWh: bill.consumptionWh,
    tariffWeiPerWh: bill.tariffWeiPerWh,
    amountWei: bill.amountWei,
    dueDate: bill.dueDate,
    createdAt: bill.createdAt,
    paid: bill.paid,
    paidAt: bill.paid ? bill.paidAt : null,
    state: billState(bill, nowSeconds),
    registryAddress: network.registryAddress,
    chainId: network.chainId,
    issuedAt: nowSeconds
  };
}

export function billTampered(bill: Pick<Bill, "meterId" | "endReadingIndex">, meters: readonly Pick<CustomerMeterView, "meter" | "readings">[]): boolean {
  return meters.find((view) => view.meter.id === bill.meterId)?.readings[Number(bill.endReadingIndex)]?.tamperDetected === true;
}

// Requisição de pagamento EIP-681: payBill(billId) com o valor exato da cobrança. Lida por wallets via QR code.
export function paymentUri(statement: Pick<BillStatement, "registryAddress" | "chainId" | "billId" | "amountWei">): string {
  return `ethereum:${statement.registryAddress}@${statement.chainId}/payBill?uint256=${statement.billId}&value=${statement.amountWei}`;
}
