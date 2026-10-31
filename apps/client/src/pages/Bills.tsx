import type { Bill } from "@tcc/types/src/index";
import { FileText, Receipt } from "lucide-react";
import {
  Badge,
  BrlEquivalent,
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
  formatReferenceMonth,
  nowSeconds,
  csvDecimal,
  formatDate,
  type Column,
  type CsvExport
} from "@tcc/ui";
import { billTampered } from "../bills/statement";
import { canOfferPayment } from "../blockchain/customer";
import type { CustomerMeterView } from "../blockchain/registry";
import type { ConnectedWallet } from "../blockchain/wallet";

interface BillsProps {
  bills: Bill[];
  // Leituras dos medidores, para marcar cobranças com violação registrada.
  meters?: readonly Pick<CustomerMeterView, "meter" | "readings">[];
  wallet: ConnectedWallet | null;
  chainId: number;
  paying: boolean;
  onPay: (bill: Bill) => void;
  onStatement: (bill: Bill) => void;
}

export function Bills({ bills, meters = [], wallet, chainId, paying, onPay, onStatement }: BillsProps) {
  const now = nowSeconds();
  const columns: Array<Column<Bill>> = [
    { key: "id", header: "Cobrança", render: (bill) => <strong>#{bill.id.toString()}</strong>, sortValue: (bill) => bill.id },
    { key: "meter", header: "Medidor", priority: "low", render: (bill) => `#${bill.meterId}`, sortValue: (bill) => bill.meterId },
    { key: "reference", header: "Referência", info: "Mês da leitura que fechou a cobrança. O período exato aparece na segunda via.", render: (bill) => <span title={`${formatDay(bill.periodStart)} – ${formatDay(bill.periodEnd)}`}>{formatReferenceMonth(bill.periodEnd)}</span>, sortValue: (bill) => bill.periodEnd },
    { key: "consumption", header: "Consumo", align: "end", render: (bill) => formatKwh(bill.consumptionWh), sortValue: (bill) => bill.consumptionWh },
    { key: "amount", header: "Valor", align: "end", info: "Consumo do período × tarifa, cobrado em ETH, a moeda deste sistema de demonstração. O valor em reais é só uma referência pela cotação do momento.", render: (bill) => <><span title={formatEth(bill.amountWei)}>{formatValue(bill.amountWei)}</span><BrlEquivalent amountWei={bill.amountWei} /></>, sortValue: (bill) => bill.amountWei },
    { key: "due", header: "Vencimento", render: (bill) => formatDay(bill.dueDate), sortValue: (bill) => bill.dueDate },
    {
      key: "status",
      header: "Status",
      info: "Em aberto: aguardando pagamento. Vencida: passou do vencimento sem pagamento. Cancelada: não há valor a pagar. “Violação” indica que o medidor registrou adulteração no período.",
      render: (bill) => {
        const state = billStateLabels[billState(bill, now)];
        return (
          <>
            <Badge tone={state.tone}>{state.label}</Badge>
            {billTampered(bill, meters) && <> <Badge title="O medidor registrou violação durante este período." tone="danger">Violação</Badge></>}
          </>
        );
      },
      sortValue: (bill) => billState(bill, now)
    },
    {
      key: "actions",
      header: "",
      // Cancelada não tem segunda via nem recibo: não há o que pagar nem comprovar; fica só o registro na tabela.
      render: (bill) => bill.cancelled ? null : (
        <div className="row-actions">
          <Button icon={<FileText aria-hidden size={14} />} onClick={() => onStatement(bill)} size="sm" variant="ghost">{bill.paid ? "Recibo" : "Segunda via"}</Button>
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
        description="Suas cobranças. O pagamento é feito em ETH, pelo valor exato da cobrança; o valor em R$ é só uma referência."
        title="Cobranças"
      />
      <Section flush>
        <DataTable
          caption="Minhas cobranças"
          columns={columns}
          empty={<EmptyState icon={<Receipt size={20} />} title="Nenhuma cobrança para esta carteira">Quando a distribuidora emitir uma cobrança para a sua carteira, ela aparece aqui.</EmptyState>}
          exportCsv={exportBills(now)}
          filters={[
            {
              label: "Status",
              options: [{ value: "pending", label: "Em aberto" }, { value: "overdue", label: "Vencidas" }, { value: "paid", label: "Pagas" }, { value: "cancelled", label: "Canceladas" }],
              predicate: (bill, value) => billState(bill, now) === value
            },
            {
              // Meses derivados das cobranças já carregadas, do mais recente ao mais antigo.
              label: "Referência",
              options: [...new Set([...bills].sort((a, b) => (a.periodEnd > b.periodEnd ? -1 : 1)).map((bill) => formatReferenceMonth(bill.periodEnd)))]
                .map((month) => ({ value: month, label: month })),
              predicate: (bill, value) => formatReferenceMonth(bill.periodEnd) === value
            }
          ]}
          initialSort={{ key: "id", direction: "desc" }}
          rowKey={(bill) => bill.id.toString()}
          rows={bills}
        />
      </Section>
      <p className="footnote">
        A cobrança passa a constar como paga assim que o pagamento é confirmado. Cobranças vencidas continuam podendo ser pagas.
      </p>
    </>
  );
}

// Gerado no navegador com as cobranças já carregadas; não consulta o contrato.
function exportBills(now: bigint): CsvExport<Bill> {
  return {
    fileName: "lumen-minhas-cobrancas",
    columns: [
      { header: "Cobrança", value: (bill) => bill.id },
      { header: "Medidor", value: (bill) => bill.meterId },
      { header: "Referência", value: (bill) => formatReferenceMonth(bill.periodEnd) },
      { header: "Início do período", value: (bill) => formatDay(bill.periodStart) },
      { header: "Fim do período", value: (bill) => formatDay(bill.periodEnd) },
      { header: "Consumo (kWh)", value: (bill) => csvDecimal(bill.consumptionWh, 3) },
      { header: "Valor (ETH)", value: (bill) => csvDecimal(bill.amountWei, 18) },
      { header: "Valor (wei)", value: (bill) => bill.amountWei },
      { header: "Vencimento", value: (bill) => formatDay(bill.dueDate) },
      { header: "Status", value: (bill) => billStateLabels[billState(bill, now)].label },
      { header: "Pago em", value: (bill) => (bill.paid ? formatDate(bill.paidAt) : "") }
    ]
  };
}
