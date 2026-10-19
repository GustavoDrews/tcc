import { useEffect, useState, type FormEvent } from "react";
import type { Bill } from "@tcc/types/src/index";
import { Layers, Receipt } from "lucide-react";
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Field,
  PageHeader,
  Section,
  billState,
  billStateLabels,
  formatAddress,
  formatDay,
  formatEth,
  formatValue,
  formatKwh,
  formatWei,
  nowSeconds,
  type Column
} from "@tcc/ui";
import type { AdminActions } from "../App";
import { getConsumptionWh } from "../blockchain/config";
import type { MeterView, RegistrySnapshot } from "../blockchain/registry";
import { BatchBilling, defaultDueDate, parseDueDate } from "../components/BatchBilling";
import { ReadingRangeSelector } from "../components/ReadingRangeSelector";

interface BillsProps {
  meters: MeterView[];
  bills: Bill[];
  snapshot: RegistrySnapshot | null;
  tariffWeiPerWh: bigint;
  disabled: boolean;
  actions: AdminActions;
  onSetTariff: (weiPerWh: bigint) => void;
  onCreateBill: (meterId: bigint, startIndex: bigint, endIndex: bigint, dueDate: bigint) => void;
}

export function Bills({ meters, bills, snapshot, tariffWeiPerWh, disabled, actions, onSetTariff, onCreateBill }: BillsProps) {
  const [batchOpen, setBatchOpen] = useState(false);
  const [singleOpen, setSingleOpen] = useState(false);
  const now = nowSeconds();

  const columns: Array<Column<Bill>> = [
    { key: "id", header: "Cobrança", render: (bill) => <strong>#{bill.id.toString()}</strong>, sortValue: (bill) => bill.id },
    { key: "meter", header: "Medidor", render: (bill) => `#${bill.meterId}`, sortValue: (bill) => bill.meterId },
    { key: "customer", header: "Cliente", priority: "low", render: (bill) => <code title={bill.customer}>{formatAddress(bill.customer)}</code>, sortValue: (bill) => bill.customer },
    { key: "period", header: "Período", priority: "low", render: (bill) => `${formatDay(bill.periodStart)} – ${formatDay(bill.periodEnd)}`, sortValue: (bill) => bill.periodEnd },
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
    }
  ];

  return (
    <>
      <PageHeader
        actions={
          <>
            <Button disabled={disabled || !snapshot} onClick={() => setSingleOpen(true)}>Cobrança individual</Button>
            <Button disabled={disabled || !snapshot} icon={<Layers aria-hidden size={16} />} onClick={() => setBatchOpen(true)} variant="primary">
              Gerar em lote
            </Button>
          </>
        }
        description="O contrato calcula consumo e valor a partir de duas leituras on-chain e impede cobrar o mesmo par de leituras duas vezes."
        title="Cobranças"
      />

      <TariffSection current={tariffWeiPerWh} disabled={disabled} onSave={onSetTariff} />

      <Section flush title="Cobranças registradas">
        <DataTable
          caption="Cobranças registradas"
          columns={columns}
          empty={<EmptyState icon={<Receipt size={20} />} title="Nenhuma cobrança registrada">Use “Gerar em lote” para cobrar os períodos não faturados.</EmptyState>}
          filter={{
            label: "Status",
            options: [{ value: "pending", label: "Em aberto" }, { value: "overdue", label: "Vencidas" }, { value: "paid", label: "Pagas" }],
            predicate: (bill, value) => billState(bill, now) === value
          }}
          initialSort={{ key: "id", direction: "desc" }}
          rowKey={(bill) => bill.id.toString()}
          rows={bills}
          search={{ placeholder: "Buscar por cobrança, medidor ou cliente", text: (bill) => `#${bill.id} #${bill.meterId} ${bill.customer}` }}
        />
      </Section>

      {snapshot && <BatchBilling actions={actions} disabled={disabled} onClose={() => setBatchOpen(false)} open={batchOpen} snapshot={snapshot} />}
      <SingleBillDialog
        bills={bills}
        disabled={disabled}
        meters={meters}
        onClose={() => setSingleOpen(false)}
        onCreate={(...args) => {
          setSingleOpen(false);
          onCreateBill(...args);
        }}
        open={singleOpen}
        tariffWeiPerWh={tariffWeiPerWh}
      />
    </>
  );
}

function TariffSection({ current, disabled, onSave }: { current: bigint; disabled: boolean; onSave: (wei: bigint) => void }) {
  const [value, setValue] = useState(current.toString());
  const [confirming, setConfirming] = useState(false);
  useEffect(() => setValue(current.toString()), [current]);
  const valid = /^[0-9]+$/.test(value) && BigInt(value) > 0n;
  const error = value && !valid ? "Informe um inteiro positivo (wei por Wh)." : undefined;

  return (
    <Section description="Aplicada às novas cobranças; cada cobrança guarda a tarifa do momento em que foi criada." title="Tarifa">
      <form
        className="inline-form"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          if (valid) setConfirming(true);
        }}
      >
        <Field error={error} hint={`Atual: ${formatWei(current)} por Wh`} id="tariff" label="Wei por Wh" required>
          <input inputMode="numeric" onChange={(event) => setValue(event.target.value.trim())} value={value} />
        </Field>
        {confirming ? (
          <div className="confirm-inline">
            <span>Alterar a tarifa de {current.toString()} para {value} wei/Wh?</span>
            <Button onClick={() => setConfirming(false)} size="sm" variant="ghost">Cancelar</Button>
            <Button disabled={disabled} onClick={() => { setConfirming(false); onSave(BigInt(value)); }} size="sm" variant="primary">Confirmar</Button>
          </div>
        ) : (
          <Button disabled={disabled || !valid || BigInt(value || "0") === current} type="submit">Salvar tarifa</Button>
        )}
      </form>
    </Section>
  );
}

function SingleBillDialog({
  open,
  meters,
  bills,
  tariffWeiPerWh,
  disabled,
  onClose,
  onCreate
}: {
  open: boolean;
  meters: MeterView[];
  bills: Bill[];
  tariffWeiPerWh: bigint;
  disabled: boolean;
  onClose: () => void;
  onCreate: (meterId: bigint, startIndex: bigint, endIndex: bigint, dueDate: bigint) => void;
}) {
  const [meterId, setMeterId] = useState("");
  const [startIndex, setStartIndex] = useState("");
  const [endIndex, setEndIndex] = useState("");
  const [dueText, setDueText] = useState(defaultDueDate);
  const [formError, setFormError] = useState("");
  const selected = meters.find(({ meter }) => meter.id.toString() === meterId);
  const alreadyBilled = bills.some((bill) =>
    bill.meterId.toString() === meterId && bill.startReadingIndex.toString() === startIndex && bill.endReadingIndex.toString() === endIndex);

  let consumption: bigint | null = null;
  let consumptionError = "";
  if (selected && startIndex !== "" && endIndex !== "") {
    if (Number(startIndex) >= Number(endIndex)) consumptionError = "A leitura final precisa ser posterior à inicial.";
    else {
      try {
        consumption = getConsumptionWh(selected.readings[Number(startIndex)].energyWh, selected.readings[Number(endIndex)].energyWh);
        if (consumption === 0n) consumptionError = "O período não tem consumo (o contrato rejeita ZeroConsumption).";
      } catch (error) {
        consumptionError = error instanceof Error ? error.message : String(error);
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const due = parseDueDate(dueText);
    if (!selected || startIndex === "" || endIndex === "") return setFormError("Selecione medidor e duas leituras.");
    if (!selected.customer) return setFormError("Medidor sem cliente associado.");
    if (alreadyBilled) return setFormError("Este período já foi cobrado.");
    if (consumptionError || consumption === null) return setFormError(consumptionError || "Escolha leituras válidas.");
    if (!due.dueDate) return setFormError(due.error ?? "");
    setFormError("");
    onCreate(selected.meter.id, BigInt(startIndex), BigInt(endIndex), due.dueDate);
  }

  return (
    <Dialog
      description="Escolha manualmente o par de leituras. Para o próximo período não faturado de vários medidores, use “Gerar em lote”."
      footer={
        <>
          <Button onClick={onClose} variant="ghost">Cancelar</Button>
          <Button disabled={disabled || alreadyBilled || Boolean(consumptionError)} form="single-bill" type="submit" variant="primary">
            {alreadyBilled ? "Período já cobrado" : "Gerar cobrança"}
          </Button>
        </>
      }
      onClose={onClose}
      open={open}
      size="lg"
      title="Cobrança individual"
    >
      <form className="stack" id="single-bill" onSubmit={submit}>
        <ReadingRangeSelector
          endIndex={endIndex}
          meterId={meterId}
          meters={meters}
          onEndChange={setEndIndex}
          onMeterChange={(value) => { setMeterId(value); setStartIndex(""); setEndIndex(""); }}
          onStartChange={setStartIndex}
          startIndex={startIndex}
        />
        <Field id="single-due" label="Vencimento" required>
          <input onChange={(event) => setDueText(event.target.value)} type="datetime-local" value={dueText} />
        </Field>
        {selected && <p className="ui-muted">Cliente: {selected.customer ?? "não associado"}</p>}
        {consumption !== null && !consumptionError && (
          <p>Consumo: <strong>{formatKwh(consumption)}</strong>{tariffWeiPerWh > 0n && <> · valor estimado <strong>{formatValue(consumption * tariffWeiPerWh)}</strong></>}</p>
        )}
        {(consumptionError || formError) && <p className="ui-field-error" role="alert">{consumptionError || formError}</p>}
      </form>
    </Dialog>
  );
}
