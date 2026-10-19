import { useEffect, useState, type FormEvent } from "react";
import type { Bill } from "@tcc/types/src/index";
import { Layers, Receipt } from "lucide-react";
import {
  Badge,
  BrlEquivalent,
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
  REFERENCE_TARIFF_BRL_PER_KWH,
  brlPerKwhToWeiPerWh,
  daysBetween,
  formatReferenceMonth,
  formatWh,
  monthId,
  formatWei,
  nowSeconds,
  parseBrlInput,
  useEthBrlQuote,
  type Column
} from "@tcc/ui";
import type { AdminActions } from "../App";
import type { MeterView, RegistrySnapshot } from "../blockchain/registry";
import { BatchBilling, defaultDueDate, parseDueDate } from "../components/BatchBilling";
import { defaultReferenceMonth, ineligibilityLabels, planNextBill, referenceMonthOptions, type BillPlan } from "../billing/batch";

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
    { key: "reference", header: "Referência", render: (bill) => <span className="nowrap" title={`${formatDay(bill.periodStart)} – ${formatDay(bill.periodEnd)}`}>{formatReferenceMonth(bill.periodEnd)}</span>, sortValue: (bill) => bill.periodEnd },
    { key: "consumption", header: "Consumo", align: "end", render: (bill) => formatKwh(bill.consumptionWh), sortValue: (bill) => bill.consumptionWh },
    { key: "amount", header: "Valor", align: "end", render: (bill) => <><span title={formatEth(bill.amountWei)}>{formatValue(bill.amountWei)}</span><BrlEquivalent amountWei={bill.amountWei} /></>, sortValue: (bill) => bill.amountWei },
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
        description="Consumo e valor são calculados a partir de duas leituras do medidor; o mesmo período não pode ser cobrado duas vezes."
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
  const [brlText, setBrlText] = useState(REFERENCE_TARIFF_BRL_PER_KWH);
  const { quote, status } = useEthBrlQuote();
  useEffect(() => setValue(current.toString()), [current]);
  const valid = /^[0-9]+$/.test(value) && BigInt(value) > 0n;
  const error = value && !valid ? "Informe um inteiro positivo (wei por Wh)." : undefined;
  const brlPerKwh = parseBrlInput(brlText);
  const brlError = brlText && !brlPerKwh ? "Informe um valor positivo, ex.: 0,98." : undefined;
  // Só converte com cotação atualizada; desatualizada ou ausente não gera sugestão.
  const canConvert = brlPerKwh !== null && status === "fresh" && quote !== null;

  return (
    <Section description="Aplicada às novas cobranças; cada cobrança guarda a tarifa do momento em que foi criada." title="Tarifa">
      <div className="tariff-grid">
        <form
          aria-label="Converter tarifa em R$/kWh"
          className="tariff-step"
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            if (canConvert) {
              setValue(brlPerKwhToWeiPerWh(brlPerKwh, quote.priceBrlE8).toString());
              setConfirming(false);
            }
          }}
        >
          <p className="tariff-step-title"><span aria-hidden>1</span>Calcular pela referência em reais</p>
          <label htmlFor="tariff-brl">Referência em R$/kWh <span className="ui-optional">(opcional)</span></label>
          <div className="tariff-control">
            <span className={brlError ? "tariff-input tariff-input-invalid" : "tariff-input"}>
              <span aria-hidden>R$</span>
              <input
                aria-describedby="tariff-brl-hint"
                aria-invalid={Boolean(brlError) || undefined}
                id="tariff-brl"
                inputMode="decimal"
                onChange={(event) => setBrlText(event.target.value)}
                value={brlText}
              />
              <span aria-hidden>/kWh</span>
            </span>
            <Button disabled={!canConvert} type="submit">Converter para wei/Wh</Button>
          </div>
          {brlError && <small className="ui-field-error">{brlError}</small>}
          <small className="ui-field-hint" id="tariff-brl-hint">
            {status === "fresh" ? "Usa a cotação atual e preenche o campo ao lado; nada é enviado até salvar." : "Conversão indisponível sem cotação ETH/BRL atualizada."}
          </small>
        </form>
        <form
          className="tariff-step"
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            if (valid) setConfirming(true);
          }}
        >
          <p className="tariff-step-title"><span aria-hidden>2</span>Gravar no contrato</p>
          <label htmlFor="tariff">Wei por Wh <span className="ui-required" aria-hidden>*</span></label>
          <div className="tariff-control">
            <span className={error ? "tariff-input tariff-input-wide tariff-input-invalid" : "tariff-input tariff-input-wide"}>
              <input
                aria-describedby="tariff-hint"
                aria-invalid={Boolean(error) || undefined}
                id="tariff"
                inputMode="numeric"
                onChange={(event) => { setValue(event.target.value.trim()); setConfirming(false); }}
                required
                value={value}
              />
              <span aria-hidden>wei/Wh</span>
            </span>
            {!confirming && (
              <Button disabled={disabled || !valid || BigInt(value || "0") === current} type="submit" variant="primary">Salvar tarifa</Button>
            )}
          </div>
          {error && <small className="ui-field-error">{error}</small>}
          <small className="ui-field-hint" id="tariff-hint">
            Atual: {formatWei(current)} por Wh<BrlEquivalent amountWei={current * 1000n} unit="/kWh" />
          </small>
          {confirming && (
            <div className="tariff-confirm" role="group" aria-label="Confirmar nova tarifa">
              <span>Alterar a tarifa de {current.toString()} para {value} wei/Wh<BrlEquivalent amountWei={BigInt(value) * 1000n} unit="/kWh" />?</span>
              <div className="tariff-confirm-actions">
                <Button onClick={() => setConfirming(false)} size="sm" variant="ghost">Cancelar</Button>
                <Button disabled={disabled} onClick={() => { setConfirming(false); onSave(BigInt(value)); }} size="sm" variant="primary">Confirmar</Button>
              </div>
            </div>
          )}
        </form>
      </div>
      <p className="ui-muted tariff-note">
        A cotação só sugere o valor: o contrato guarda a tarifa em wei/Wh e cada cobrança fica fixa em wei ao ser emitida. Uma
        cotação nova muda o equivalente em R$, não a tarifa gravada.
      </p>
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
  const [monthValue, setMonthValue] = useState("");
  const [dueText, setDueText] = useState(defaultDueDate);
  const [formError, setFormError] = useState("");
  const selected = meters.find(({ meter }) => meter.id.toString() === meterId);
  const months = selected ? referenceMonthOptions([selected]) : [];
  const month = months.find((key) => monthId(key) === monthValue) ?? null;
  const plan = selected && month ? planNextBill(selected, bills, tariffWeiPerWh, month) : null;

  function selectMeter(value: string) {
    const view = meters.find(({ meter }) => meter.id.toString() === value);
    const suggested = view ? defaultReferenceMonth([view], bills, tariffWeiPerWh) : null;
    setMeterId(value);
    setMonthValue(suggested ? monthId(suggested) : "");
    setFormError("");
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const due = parseDueDate(dueText);
    if (!plan) return setFormError("Selecione o medidor e o mês de referência.");
    if (!plan.eligible) return setFormError(ineligibilityLabels[plan.reason!]);
    if (!due.dueDate) return setFormError(due.error ?? "");
    setFormError("");
    onCreate(plan.meterId, plan.startIndex, plan.endIndex, due.dueDate);
  }

  return (
    <Dialog
      description="Escolha o medidor e o mês de referência. O período vai da última leitura já faturada até a última leitura do mês."
      footer={
        <>
          <Button onClick={onClose} variant="ghost">Cancelar</Button>
          <Button disabled={disabled || !plan?.eligible} form="single-bill" type="submit" variant="primary">Gerar cobrança</Button>
        </>
      }
      onClose={onClose}
      open={open}
      size="lg"
      title="Cobrança individual"
    >
      <form className="stack" id="single-bill" onSubmit={submit}>
        <div className="ui-form-grid">
          <Field id="single-meter" label="Medidor" required>
            <select onChange={(event) => selectMeter(event.target.value)} value={meterId}>
              <option value="">Selecione…</option>
              {meters.map(({ meter }) => <option key={meter.id.toString()} value={meter.id.toString()}>Medidor #{meter.id.toString()}</option>)}
            </select>
          </Field>
          <Field id="single-month" label="Mês de referência" required>
            <select disabled={!selected} onChange={(event) => { setMonthValue(event.target.value); setFormError(""); }} value={monthValue}>
              {months.length === 0 && <option value="">{selected ? "Sem leituras" : "Selecione o medidor"}</option>}
              {months.map((key) => <option key={monthId(key)} value={monthId(key)}>{formatReferenceMonth(key)}</option>)}
            </select>
          </Field>
          <Field id="single-due" label="Vencimento" required>
            <input onChange={(event) => setDueText(event.target.value)} type="datetime-local" value={dueText} />
          </Field>
        </div>
        {selected && <p className="ui-muted">Cliente: {selected.customer ?? "não associado"}</p>}
        {plan?.eligible && <PlanSummary plan={plan} />}
        {plan && !plan.eligible && !formError && <p className="ui-field-error" role="alert">{ineligibilityLabels[plan.reason!]}</p>}
        {formError && <p className="ui-field-error" role="alert">{formError}</p>}
      </form>
    </Dialog>
  );
}

// Resumo no formato de fatura: leitura anterior | leitura atual | nº de dias | consumo | valor estimado.
function PlanSummary({ plan }: { plan: BillPlan }) {
  const { start, end } = plan;
  if (!start || !end || plan.estimatedAmountWei === null || plan.consumptionWh === null) return null;
  return (
    <section aria-label="Resumo da cobrança" className="plan-summary">
      <p><strong>Ref. {formatReferenceMonth(end.timestamp)}</strong></p>
      <div className="ui-table-scroll">
        <table className="ui-table">
          <thead>
            <tr><th>Leitura anterior</th><th>Leitura atual</th><th className="ui-align-end">Nº de dias</th><th className="ui-align-end">Consumo</th><th className="ui-align-end">Valor estimado</th></tr>
          </thead>
          <tbody>
            <tr>
              <td>{formatDay(start.timestamp)}<small className="ui-brl">{formatWh(start.energyWh)}</small></td>
              <td>{formatDay(end.timestamp)}<small className="ui-brl">{formatWh(end.energyWh)}</small></td>
              <td className="ui-align-end">{daysBetween(start.timestamp, end.timestamp).toString()}</td>
              <td className="ui-align-end">{formatKwh(plan.consumptionWh)}</td>
              <td className="ui-align-end">{formatValue(plan.estimatedAmountWei)}<BrlEquivalent amountWei={plan.estimatedAmountWei} /></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
