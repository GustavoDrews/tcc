import type { Bill } from "@tcc/types/src/index";
import { FileText, Receipt } from "lucide-react";
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  PageHeader,
  Section,
  billState,
  billStateLabels,
  formatDay,
  formatEth,
  formatValue,
  formatKwh,
  nowSeconds,
  type Column
} from "@tcc/ui";
import { canOfferPayment } from "../blockchain/customer";
import type { ConnectedWallet } from "../blockchain/wallet";

interface BillsProps {
  bills: Bill[];
  wallet: ConnectedWallet | null;
  chainId: number;
  paying: boolean;
  onPay: (bill: Bill) => void;
  onStatement: (bill: Bill) => void;
}

export function Bills({ bills, wallet, chainId, paying, onPay, onStatement }: BillsProps) {
  const now = nowSeconds();
  const columns: Array<Column<Bill>> = [
    { key: "id", header: "Cobrança", render: (bill) => <strong>#{bill.id.toString()}</strong>, sortValue: (bill) => bill.id },
    { key: "meter", header: "Medidor", priority: "low", render: (bill) => `#${bill.meterId}`, sortValue: (bill) => bill.meterId },
    { key: "period", header: "Período", render: (bill) => `${formatDay(bill.periodStart)} – ${formatDay(bill.periodEnd)}`, sortValue: (bill) => bill.periodEnd },
    { key: "consumption", header: "Consumo", align: "end", render: (bill) => formatKwh(bill.consumptionWh), sortValue: (bill) => bill.consumptionWh },
    { key: "amount", header: "Valor", align: "end", render: (bill) => <span title={formatEth(bill.amountWei)}>{formatValue(bill.amountWei)}</span>, sortValue: (bill) => bill.amountWei },
    { key: "due", header: "Vencimento", render: (bill) => formatDay(bill.dueDate), sortValue: (bill) => bill.dueDate },
    {
      key: "status",
      header: "Status",
      render: (bill) => {
        const state = billStateLabels[billState(bill, now)];
        return <Badge tone={state.tone}>{state.label}</Badge>;
      },
      sortValue: (bill) => billState(bill, now)
    },
    {
      key: "actions",
      header: "",
      render: (bill) => (
        <div className="row-actions">
          <Button icon={<FileText aria-hidden size={14} />} onClick={() => onStatement(bill)} size="sm" variant="ghost">Segunda via</Button>
          {!bill.paid && (
            <Button disabled={paying || !canOfferPayment(bill, wallet, chainId)} onClick={() => onPay(bill)} size="sm" variant="primary">
              Pagar
            </Button>
          )}
        </div>
      )
    }
  ];

  return (
    <>
      <PageHeader
        description="Cobranças registradas no contrato para esta carteira. O pagamento é feito em ETH (rede local de demonstração) com o valor exato da cobrança."
        title="Cobranças"
      />
      <Section flush>
        <DataTable
          caption="Minhas cobranças"
          columns={columns}
          empty={<EmptyState icon={<Receipt size={20} />} title="Nenhuma cobrança para esta carteira" />}
          filter={{
            label: "Status",
            options: [{ value: "pending", label: "Em aberto" }, { value: "overdue", label: "Vencidas" }, { value: "paid", label: "Pagas" }],
            predicate: (bill, value) => billState(bill, now) === value
          }}
          initialSort={{ key: "id", direction: "desc" }}
          rowKey={(bill) => bill.id.toString()}
          rows={bills}
        />
      </Section>
      <p className="footnote">
        O contrato valida cliente, valor e estado no pagamento; a cobrança só aparece como paga após confirmação on-chain.
        “Vencida” é indicado pela interface quando a data passa; o contrato continua aceitando o pagamento.
      </p>
    </>
  );
}
