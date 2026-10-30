import { useEffect, useState, type FormEvent } from "react";
import type { Bill } from "@tcc/types/src/index";
import { Ban, Layers, Receipt, SlidersHorizontal } from "lucide-react";
import {
  Badge,
  BrlEquivalent,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  InfoTip,
  Field,
  KeyValueList,
  Notice,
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
  csvDecimal,
  formatDate,
  isBillOpen,
  nowSeconds,
  parseBrlInput,
  useEthBrlQuote,
  type Column,
  type CsvExport,
  type TableFilter,
  plural
} from "@tcc/ui";
import type { AdminActions } from "../App";
import { PERMISSIONS, type Permission } from "../auth/permissions";
import type { MeterView, RegistrySnapshot } from "../blockchain/registry";
import { BatchBilling, defaultDueDate, parseDueDate } from "../components/BatchBilling";
import { billTampered, defaultReferenceMonth, ineligibilityLabels, planNextBill, referenceMonthOptions, warningLabels, type BillPlan } from "../billing/batch";

interface BillsProps {
  meters: MeterView[];
  bills: Bill[];
  snapshot: RegistrySnapshot | null;
  tariffWeiPerWh: bigint;
  disabled: boolean;
  actions: AdminActions;
  onSetTariff: (weiPerWh: bigint) => void;
  onCreateBill: (meterId: bigint, startIndex: bigint, endIndex: bigint, dueDate: bigint) => void;
  onCancelBill: (billId: bigint, reason: string) => void;
  // Esconde o que o perfil não pode fazer (só organiza a tela: a API é quem autoriza). Sem a prop, tudo aparece.
  can?: (permission: Permission) => boolean;
}

const allowAll = () => true;

export function Bills({ meters, bills, snapshot, tariffWeiPerWh, disabled, actions, onSetTariff, onCreateBill, onCancelBill, can = allowAll }: BillsProps) {
  const [batchOpen, setBatchOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<Bill | null>(null);
  const [singleOpen, setSingleOpen] = useState(false);
  const [tariffOpen, setTariffOpen] = useState(false);
  const now = nowSeconds();

  const columns: Array<Column<Bill>> = [
    { key: "id", header: "Cobrança", render: (bill) => <strong>#{bill.id.toString()}</strong>, sortValue: (bill) => bill.id },
    { key: "meter", header: "Medidor", render: (bill) => `#${bill.meterId}`, sortValue: (bill) => bill.meterId },
    { key: "customer", header: "Cliente", priority: "low", render: (bill) => <code title={bill.customer}>{formatAddress(bill.customer)}</code>, sortValue: (bill) => bill.customer },
    { key: "reference", header: "Referência", info: "Mês da leitura que fecha o período cobrado.", render: (bill) => <span className="nowrap" title={`${formatDay(bill.periodStart)} – ${formatDay(bill.periodEnd)}`}>{formatReferenceMonth(bill.periodEnd)}</span>, sortValue: (bill) => bill.periodEnd },
    { key: "consumption", header: "Consumo", align: "end", render: (bill) => formatKwh(bill.consumptionWh), sortValue: (bill) => bill.consumptionWh },
    { key: "amount", header: "Valor", align: "end", render: (bill) => <><span title={formatEth(bill.amountWei)}>{formatValue(bill.amountWei)}</span><BrlEquivalent amountWei={bill.amountWei} /></>, sortValue: (bill) => bill.amountWei },
    { key: "due", header: "Vencimento", render: (bill) => formatDay(bill.dueDate), sortValue: (bill) => bill.dueDate },
    {
      key: "status",
      header: "Status",
      render: (bill) => {
        const state = billStateLabels[billState(bill, now)];
        return (
          <span className="badge-stack">
            <Badge tone={state.tone}>{state.label}</Badge>
            {billTampered(bill, meters) && <Badge tone="danger">Violação</Badge>}
          </span>
        );
      },
      sortValue: (bill) => billState(bill, now)
    },
    {
      key: "actions",
      header: "",
      // Só cobrança em aberto pode ser cancelada; o contrato rejeita paga ou já cancelada de qualquer forma.
      render: (bill) => isBillOpen(bill) && can(PERMISSIONS.billsCancel) && (
        <Button
          aria-label={`Cancelar cobrança #${bill.id}`}
          disabled={disabled}
          icon={<Ban aria-hidden size={14} />}
          onClick={() => setCancelTarget(bill)}
          size="sm"
          variant="ghost"
        >
          Cancelar
        </Button>
      )
    }
  ];

  return (
    <>
      <PageHeader
        actions={
          <>
            {can(PERMISSIONS.tariffSet) && <Button disabled={!snapshot} icon={<SlidersHorizontal aria-hidden size={16} />} onClick={() => setTariffOpen(true)}>Alterar tarifa</Button>}
            {can(PERMISSIONS.billsCreate) && <Button disabled={disabled || !snapshot} onClick={() => setSingleOpen(true)}>Cobrança individual</Button>}
            {can(PERMISSIONS.billsCreate) && (
              <Button disabled={disabled || !snapshot} icon={<Layers aria-hidden size={16} />} onClick={() => setBatchOpen(true)} variant="primary">
                Gerar em lote
              </Button>
            )}
          </>
        }
        description="Consumo e valor vêm de duas leituras do medidor. O mesmo período não pode ser cobrado duas vezes."
        title="Cobranças"
      />

      <p className="tariff-summary">
        Tarifa vigente: <strong>{formatWei(tariffWeiPerWh)}</strong> por Wh<BrlEquivalent amountWei={tariffWeiPerWh * 1000n} unit="/kWh" />
      </p>

      <Section flush title="Cobranças registradas">
        <DataTable
          caption="Cobranças registradas"
          columns={columns}
          empty={<EmptyState icon={<Receipt size={20} />} title="Nenhuma cobrança registrada">Use “Gerar em lote” para cobrar os períodos não faturados.</EmptyState>}
          exportCsv={billsExport(now)}
          filters={billFilters(bills, now)}
          initialSort={{ key: "id", direction: "desc" }}
          rowKey={(bill) => bill.id.toString()}
          rows={bills}
          search={{ placeholder: "Buscar por cobrança, medidor ou cliente", text: (bill) => `#${bill.id} #${bill.meterId} ${bill.customer}` }}
          summary={(visible) => <BillsSummary bills={visible} />}
        />
      </Section>

      <Dialog
        description="Vale para as novas cobranças. Cada cobrança guarda a tarifa do momento em que foi criada."
        onClose={() => setTariffOpen(false)}
        open={tariffOpen}
        size="lg"
        title="Alterar tarifa"
      >
        <TariffSection
          current={tariffWeiPerWh}
          disabled={disabled}
          onSave={(wei) => {
            setTariffOpen(false);
            onSetTariff(wei);
          }}
        />
      </Dialog>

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
      <CancelBillDialog
        bill={cancelTarget}
        disabled={disabled}
        onClose={() => setCancelTarget(null)}
        onConfirm={(billId, reason) => {
          setCancelTarget(null);
          onCancelBill(billId, reason);
        }}
      />
    </>
  );
}

const CANCEL_REASON_MAX = 200;

// Cancelamento administrativo: não envolve ETH. O motivo vai só para o evento `BillCancelled` (trilha de auditoria).
function CancelBillDialog({
  bill,
  disabled,
  onClose,
  onConfirm
}: {
  bill: Bill | null;
  disabled: boolean;
  onClose: () => void;
  onConfirm: (billId: bigint, reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { setReason(""); setError(""); }, [bill?.id]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = reason.trim();
    if (!bill) return;
    if (!trimmed) return setError("Informe o motivo do cancelamento.");
    onConfirm(bill.id, trimmed);
  }

  return (
    <Dialog
      description="A cobrança continua no registro, marcada como cancelada, e o período volta a poder ser cobrado."
      footer={
        <>
          <Button onClick={onClose} variant="ghost">Voltar</Button>
          <Button disabled={disabled || !reason.trim()} form="cancel-bill" type="submit" variant="danger">Confirmar cancelamento</Button>
        </>
      }
      onClose={onClose}
      open={bill !== null}
      title={bill ? `Cancelar cobrança #${bill.id}` : "Cancelar cobrança"}
    >
      {bill && (
        <form className="stack" id="cancel-bill" onSubmit={submit}>
          <KeyValueList
            items={[
              { label: "Medidor", value: `#${bill.meterId}` },
              { label: "Cliente", value: bill.customer, mono: true },
              { label: "Período", value: `${formatDay(bill.periodStart)} – ${formatDay(bill.periodEnd)} (leituras ${bill.startReadingIndex} a ${bill.endReadingIndex})` },
              { label: "Consumo", value: formatKwh(bill.consumptionWh) },
              { label: "Valor", value: formatValue(bill.amountWei) }
            ]}
          />
          <Notice tone="warning" title="Ação administrativa, sem reembolso">
            Só cobranças ainda não pagas podem ser canceladas, e nenhum valor é movimentado. Depois de confirmado, o cancelamento não
            pode ser desfeito: a cobrança não pode mais ser paga e o mesmo período pode receber uma nova cobrança corrigida.
          </Notice>
          <Field error={error || undefined} hint="O motivo fica gravado no registro, junto com o cancelamento." id="cancel-reason" label="Motivo" required>
            <textarea
              maxLength={CANCEL_REASON_MAX}
              onChange={(event) => { setReason(event.target.value); setError(""); }}
              rows={3}
              value={reason}
            />
          </Field>
        </form>
      )}
    </Dialog>
  );
}

function TariffSection({ current, disabled, onSave }: { current: bigint; disabled: boolean; onSave: (wei: bigint) => void }) {
  const [value, setValue] = useState(current.toString());
  const [confirming, setConfirming] = useState(false);
  const [brlText, setBrlText] = useState(REFERENCE_TARIFF_BRL_PER_KWH);
  const { quote, status } = useEthBrlQuote();
  useEffect(() => setValue(current.toString()), [current]);
  const valid = /^[0-9]+$/.test(value) && BigInt(value) > 0n;
  const error = value && !valid ? "Informe um número inteiro positivo, em wei por Wh." : undefined;
  const brlPerKwh = parseBrlInput(brlText);
  const brlError = brlText && !brlPerKwh ? "Informe um valor positivo, ex.: 0,98." : undefined;
  // Só converte com cotação atualizada; desatualizada ou ausente não gera sugestão.
  const canConvert = brlPerKwh !== null && status === "fresh" && quote !== null;

  return (
    <>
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
          <div className="ui-field-label">
            <label htmlFor="tariff-brl">Referência em R$/kWh<span className="ui-optional"> opcional</span></label>
            <InfoTip label="Referência em R$/kWh">Preço da energia em reais que você quer cobrar. Com a cotação ETH/BRL atual, o portal sugere a tarifa equivalente em wei/Wh.</InfoTip>
          </div>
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
            {status === "fresh" ? "Usa a cotação atual e preenche o campo da etapa 2; nada é enviado até salvar." : "Conversão indisponível sem cotação ETH/BRL atualizada."}
          </small>
        </form>
        <form
          className="tariff-step"
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            if (valid) setConfirming(true);
          }}
        >
          <p className="tariff-step-title"><span aria-hidden>2</span>Gravar no registro</p>
          <div className="ui-field-label">
            <label htmlFor="tariff">Wei por Wh <span className="ui-required" aria-hidden>*</span></label>
            <InfoTip label="Wei por Wh">Wei é a menor fração do ETH: 1 ETH = 10¹⁸ wei. Cada cobrança vale consumo em Wh × esta tarifa e fica fixa ao ser emitida.</InfoTip>
          </div>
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
        A cotação só sugere o valor: o registro guarda a tarifa em wei/Wh e cada cobrança fica fixa em wei ao ser emitida. Uma
        cotação nova muda o equivalente em R$, não a tarifa gravada.
      </p>
    </>
  );
}

const DAY = 86_400n;

// Opções derivadas das próprias cobranças carregadas: filtrar não consulta o contrato.
function billFilters(bills: readonly Bill[], now: bigint): Array<TableFilter<Bill>> {
  const unique = <T,>(values: T[]) => [...new Set(values)];
  const meterIds = unique(bills.map((bill) => bill.meterId)).sort((a, b) => (a < b ? -1 : 1));
  const months = unique([...bills].sort((a, b) => (a.periodEnd > b.periodEnd ? -1 : 1)).map((bill) => formatReferenceMonth(bill.periodEnd)));
  const customers = unique(bills.map((bill) => bill.customer.toLowerCase()));
  const dueWithin = (bill: Bill, days: bigint) => isBillOpen(bill) && bill.dueDate >= now && bill.dueDate <= now + days * DAY;
  return [
    {
      label: "Status",
      options: [{ value: "pending", label: "Em aberto" }, { value: "overdue", label: "Vencidas" }, { value: "paid", label: "Pagas" }, { value: "cancelled", label: "Canceladas" }],
      predicate: (bill, value) => billState(bill, now) === value
    },
    {
      label: "Medidor",
      options: meterIds.map((id) => ({ value: id.toString(), label: `#${id}` })),
      predicate: (bill, value) => bill.meterId.toString() === value
    },
    {
      label: "Referência",
      options: months.map((month) => ({ value: month, label: month })),
      predicate: (bill, value) => formatReferenceMonth(bill.periodEnd) === value
    },
    {
      label: "Cliente",
      options: customers.map((customer) => ({ value: customer, label: formatAddress(customer) })),
      predicate: (bill, value) => bill.customer.toLowerCase() === value
    },
    {
      label: "Vencimento",
      options: [{ value: "7", label: "Vence em até 7 dias" }, { value: "30", label: "Vence em até 30 dias" }],
      predicate: (bill, value) => dueWithin(bill, BigInt(value))
    }
  ];
}

function billsExport(now: bigint): CsvExport<Bill> {
  return {
    fileName: "lumen-cobrancas",
    columns: [
      { header: "Cobrança", value: (bill) => bill.id },
      { header: "Medidor", value: (bill) => bill.meterId },
      { header: "Cliente", value: (bill) => bill.customer },
      { header: "Referência", value: (bill) => formatReferenceMonth(bill.periodEnd) },
      { header: "Início do período", value: (bill) => formatDay(bill.periodStart) },
      { header: "Fim do período", value: (bill) => formatDay(bill.periodEnd) },
      { header: "Consumo (kWh)", value: (bill) => csvDecimal(bill.consumptionWh, 3) },
      { header: "Tarifa (wei/Wh)", value: (bill) => bill.tariffWeiPerWh },
      { header: "Valor (ETH)", value: (bill) => csvDecimal(bill.amountWei, 18) },
      { header: "Valor (wei)", value: (bill) => bill.amountWei },
      { header: "Vencimento", value: (bill) => formatDay(bill.dueDate) },
      { header: "Status", value: (bill) => billStateLabels[billState(bill, now)].label },
      { header: "Pago em", value: (bill) => (bill.paid ? formatDate(bill.paidAt) : "") }
    ]
  };
}

// Total = cobranças válidas (pagas + em aberto); canceladas aparecem só na contagem, sem valor.
function BillsSummary({ bills }: { bills: readonly Bill[] }) {
  const valid = bills.filter((bill) => !bill.cancelled);
  const total = valid.reduce((sum, bill) => sum + bill.amountWei, 0n);
  const open = bills.filter(isBillOpen);
  const openTotal = open.reduce((sum, bill) => sum + bill.amountWei, 0n);
  const cancelled = bills.length - valid.length;
  return (
    <>
      <strong>{bills.length}</strong> {bills.length === 1 ? "cobrança" : "cobranças"} · total <strong>{formatValue(total)}</strong>
      {" "}· em aberto <strong>{formatValue(openTotal)}</strong> ({open.length})
      {cancelled > 0 && <> · {plural(cancelled, "cancelada", "canceladas")}, fora dos totais</>}
    </>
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
          <Field id="single-month" info="O medidor é cobrado da leitura final da última cobrança (ou da primeira leitura) até a última leitura deste mês." label="Mês de referência" required>
            <select disabled={!selected} onChange={(event) => { setMonthValue(event.target.value); setFormError(""); }} value={monthValue}>
              {months.length === 0 && <option value="">{selected ? "Sem leituras" : "Selecione o medidor"}</option>}
              {months.map((key) => <option key={monthId(key)} value={monthId(key)}>{formatReferenceMonth(key)}</option>)}
            </select>
          </Field>
          <Field id="single-due" info="Data limite de pagamento mostrada ao cliente. Depois dela, a cobrança aparece como vencida." label="Vencimento" required>
            <input onChange={(event) => setDueText(event.target.value)} type="datetime-local" value={dueText} />
          </Field>
        </div>
        {selected && <p className="ui-muted">Cliente: {selected.customer ?? "não associado"}</p>}
        {plan && plan.warnings.length > 0 && (
          <div className="badge-stack">{plan.warnings.map((warning) => <Badge key={warning} tone="warning">{warningLabels[warning]}</Badge>)}</div>
        )}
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
