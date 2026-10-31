import { useEffect, useMemo, useRef, useState } from "react";
import { Layers } from "lucide-react";
import {
  CopyButton,
  Badge,
  BrlEquivalent,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Field,
  Notice,
  QuoteReference,
  Stepper,
  formatAddress,
  formatBytes32,
  formatDay,
  formatValue,
  formatKwh,
  formatReferenceMonth,
  monthId,
  type Column,
  type MonthKey,
  plural
} from "@tcc/ui";
import type { AdminActions } from "../App";
import type { RegistrySnapshot } from "../blockchain/registry";
import {
  batchKey,
  defaultReferenceMonth,
  ineligibilityLabels,
  planNextBill,
  prepareRetry,
  referenceMonthOptions,
  runBatch,
  summarizeBatch,
  warningLabels,
  type BatchItem,
  type BillPlan,
  type ItemStatus
} from "../billing/batch";

type Stage = "select" | "review" | "run";

interface BatchBillingProps {
  open: boolean;
  snapshot: RegistrySnapshot;
  actions: AdminActions;
  disabled: boolean;
  onClose: () => void;
}

export function defaultDueDate(now = Date.now()): string {
  const due = new Date(now + 7 * 24 * 60 * 60 * 1000);
  due.setMinutes(due.getMinutes() - due.getTimezoneOffset());
  return due.toISOString().slice(0, 16);
}

export function parseDueDate(value: string, nowMs = Date.now()): { dueDate?: bigint; error?: string } {
  const time = new Date(value).getTime();
  if (!value || !Number.isFinite(time)) return { error: "Informe a data de vencimento." };
  if (time <= nowMs) return { error: "O vencimento precisa ser uma data futura." };
  return { dueDate: BigInt(Math.floor(time / 1000)) };
}

function periodLabel(plan: BillPlan): string {
  return plan.start && plan.end && plan.endIndex > plan.startIndex
    ? `${formatDay(plan.start.timestamp)} – ${formatDay(plan.end.timestamp)}`
    : "—";
}

// "09/2026" (mês da leitura atual), com as datas das leituras no title.
function ReferenceCell({ plan }: { plan: BillPlan }) {
  if (!plan.end || plan.endIndex <= plan.startIndex) return <span className="ui-muted">—</span>;
  return <span className="nowrap" title={periodLabel(plan)}>{formatReferenceMonth(plan.end.timestamp)}</span>;
}

export function BatchBilling({ open, snapshot, actions, disabled, onClose }: BatchBillingProps) {
  const [stage, setStage] = useState<Stage>("select");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dueText, setDueText] = useState(defaultDueDate);
  const [dueError, setDueError] = useState("");
  const [month, setMonth] = useState<MonthKey | null>(null);
  const [items, setItems] = useState<BatchItem[]>([]);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  const stopRef = useRef(false);
  const dueRef = useRef<bigint>(0n);

  const months = useMemo(() => referenceMonthOptions(snapshot.meters), [snapshot]);
  const plans = useMemo(
    () => (month ? snapshot.meters.map((view) => planNextBill(view, snapshot.bills, snapshot.tariffWeiPerWh, month)) : []),
    [snapshot, month]
  );
  const eligible = plans.filter((plan) => plan.eligible);

  useEffect(() => {
    if (!open) return;
    setStage("select");
    setSelected(new Set());
    setItems([]);
    setDueText(defaultDueDate());
    setDueError("");
    setMonth(defaultReferenceMonth(snapshot.meters, snapshot.bills, snapshot.tariffWeiPerWh));
    // Só ao abrir: um refresh do snapshot não troca o mês escolhido.
  }, [open]);

  // Seleção sempre restrita aos elegíveis atuais (o snapshot pode mudar após um refresh).
  const selectedPlans = eligible.filter((plan) => selected.has(batchKey(plan)));

  async function execute(queue: BatchItem[]) {
    if (runningRef.current || disabled) return;
    runningRef.current = true;
    stopRef.current = false;
    setRunning(true);
    actions.setOperationRunning(true);
    setItems(queue);
    try {
      const result = await runBatch(queue, {
        dueDate: dueRef.current,
        submit: actions.submit,
        findReceipt: actions.findReceipt,
        shouldContinue: () => !stopRef.current,
        onItem: (key, status: ItemStatus) =>
          setItems((current) => current.map((item) => (batchKey(item.plan) === key ? { ...item, status } : item)))
      });
      setItems(result);
    } finally {
      runningRef.current = false;
      setRunning(false);
      actions.setOperationRunning(false);
      void actions.refresh();
    }
  }

  function start() {
    const parsed = parseDueDate(dueText);
    if (!parsed.dueDate) {
      setDueError(parsed.error ?? "");
      setStage("select");
      return;
    }
    dueRef.current = parsed.dueDate;
    setStage("run");
    void execute(selectedPlans.map((plan) => ({ plan, status: { state: "queued" } })));
  }

  async function retry() {
    const parsed = parseDueDate(dueText);
    if (!parsed.dueDate) {
      setDueError(parsed.error ?? "");
      return;
    }
    dueRef.current = parsed.dueDate;
    const fresh = await actions.refresh();
    if (!fresh) return;
    void execute(await prepareRetry(items, fresh, actions.findReceipt));
  }

  const summary = summarizeBatch(items);
  const processed = items.length - summary.pending;
  const totalEstimated = selectedPlans.reduce((total, plan) => total + (plan.estimatedAmountWei ?? 0n), 0n);

  const selectColumns: Array<Column<BillPlan>> = [
    { key: "meter", header: "Medidor", render: (plan) => <strong>#{plan.meterId.toString()}</strong>, sortValue: (plan) => plan.meterId },
    { key: "customer", header: "Cliente", render: (plan) => plan.customer ? <code title={plan.customer}>{formatAddress(plan.customer)}</code> : <span className="ui-muted">—</span>, sortValue: (plan) => plan.customer ?? "" },
    { key: "reference", header: "Referência", render: (plan) => <ReferenceCell plan={plan} />, sortValue: (plan) => plan.end?.timestamp ?? 0n },
    { key: "readings", header: "Leituras", info: "Posição da leitura inicial e da final do período na lista de leituras do medidor.", priority: "low", render: (plan) => plan.endIndex > plan.startIndex ? `${plan.startIndex} → ${plan.endIndex}` : "—" },
    { key: "consumption", header: "Consumo", align: "end", render: (plan) => plan.consumptionWh === null ? "—" : formatKwh(plan.consumptionWh), sortValue: (plan) => plan.consumptionWh },
    { key: "amount", header: "Valor estimado", info: "Consumo × tarifa vigente. O valor oficial é calculado pelo registro na emissão.", align: "end", render: (plan) => plan.estimatedAmountWei === null ? "—" : formatValue(plan.estimatedAmountWei), sortValue: (plan) => plan.estimatedAmountWei },
    {
      key: "eligibility",
      header: "Elegibilidade",
      info: "Elegível: tem cliente e leitura nova no mês. Sem leitura nova: nada foi medido depois da última cobrança. Avisos como medidor inativo ou violação não impedem a cobrança.",
      render: (plan) => (
        <div className="badge-stack">
          {plan.eligible ? <Badge tone="success">Elegível</Badge> : <Badge title={plan.reason === "insufficient-readings" ? "Não há leitura posterior à leitura final da última cobrança." : undefined} tone="neutral">{ineligibilityLabels[plan.reason!]}</Badge>}
          {plan.warnings.map((warning) => <Badge key={warning} tone="warning">{warningLabels[warning]}</Badge>)}
        </div>
      ),
      sortValue: (plan) => (plan.eligible ? 0 : 1)
    }
  ];

  const footer = stage === "select" ? (
    <>
      <span className="footer-count" aria-live="polite">{plural(selectedPlans.length, "selecionado", "selecionados")} de {plural(eligible.length, "elegível", "elegíveis")}</span>
      <Button onClick={onClose} variant="ghost">Cancelar</Button>
      <Button
        disabled={selectedPlans.length === 0}
        onClick={() => {
          const parsed = parseDueDate(dueText);
          setDueError(parsed.error ?? "");
          if (parsed.dueDate) setStage("review");
        }}
        variant="primary"
      >
        Revisar {selectedPlans.length || ""} {selectedPlans.length === 1 ? "cobrança" : "cobranças"}
      </Button>
    </>
  ) : stage === "review" ? (
    <>
      <Button onClick={() => setStage("select")} variant="ghost">Alterar seleção</Button>
      <Button disabled={disabled} onClick={start} variant="primary">Confirmar e gerar {plural(selectedPlans.length, "cobrança", "cobranças")}</Button>
    </>
  ) : (
    <>
      {running && <Button onClick={() => { stopRef.current = true; }} variant="danger">Interromper restantes</Button>}
      {!running && summary.recoverable > 0 && (
        <Button disabled={disabled} onClick={() => void retry()} variant="primary">Repetir {plural(summary.recoverable, "falha recuperável", "falhas recuperáveis")}</Button>
      )}
      {!running && <Button onClick={onClose}>Fechar</Button>}
    </>
  );

  return (
    <Dialog
      description="O portal emite uma cobrança por medidor, em sequência."
      dismissible={!running}
      footer={footer}
      onClose={onClose}
      open={open}
      size="lg"
      title="Gerar cobranças em lote"
    >
      <Stepper current={["select", "review", "run"].indexOf(stage)} steps={["Seleção", "Revisão", "Processamento"]} />

      {stage === "select" && (
        <>
          <div className="batch-head">
            <Field id="batch-month" info="Cada medidor é cobrado da leitura final da última cobrança (ou da primeira leitura) até a última leitura deste mês." label="Mês de referência" required>
              <select
                onChange={(event) => { setMonth(months.find((key) => monthId(key) === event.target.value) ?? null); setSelected(new Set()); }}
                value={month ? monthId(month) : ""}
              >
                {months.length === 0 && <option value="">Sem leituras</option>}
                {months.map((key) => <option key={monthId(key)} value={monthId(key)}>{formatReferenceMonth(key)}</option>)}
              </select>
            </Field>
            <Field error={dueError} hint="Vale para todo o lote." id="batch-due" info="Data limite de pagamento mostrada ao cliente. Depois dela, a cobrança aparece como vencida." label="Vencimento" required>
              <input onChange={(event) => { setDueText(event.target.value); setDueError(""); }} type="datetime-local" value={dueText} />
            </Field>
            <p className="ui-muted">
              Valores estimados com a tarifa vigente, {snapshot.tariffWeiPerWh.toString()} wei/Wh; o valor oficial é calculado na emissão.
              <BrlEquivalent amountWei={snapshot.tariffWeiPerWh * 1000n} unit="/kWh" />
            </p>
          </div>
          <DataTable
            caption="Medidores para cobrança em lote"
            columns={selectColumns}
            empty={<EmptyState icon={<Layers size={20} />} title="Nenhum medidor registrado" />}
            filters={[{ label: "Elegibilidade", options: [{ value: "eligible", label: "Somente elegíveis" }, { value: "ineligible", label: "Somente inelegíveis" }], predicate: (plan, value) => (value === "eligible") === plan.eligible }]}
            pageSize={8}
            rowKey={batchKey}
            rows={plans}
            search={{ placeholder: "Buscar medidor ou cliente", text: (plan) => `#${plan.meterId} ${plan.customer ?? ""}` }}
            selection={{ selected, onChange: setSelected, isSelectable: (plan) => plan.eligible, rowLabel: (plan) => `medidor ${plan.meterId}` }}
          />
        </>
      )}

      {stage === "review" && (
        <>
          <Notice tone="info" title={`${plural(selectedPlans.length, "cobrança", "cobranças")} a emitir`}>
            O portal emite uma cobrança por medidor, em sequência. Cada cobrança só é considerada emitida depois da
            confirmação; falhas individuais não desfazem as já confirmadas.
          </Notice>
          <div className="ui-table-scroll">
            <table className="ui-table">
              <thead><tr><th>Medidor</th><th>Cliente</th><th>Referência</th><th>Leituras</th><th className="ui-align-end">Consumo</th><th className="ui-align-end">Valor estimado</th></tr></thead>
              <tbody>
                {selectedPlans.map((plan) => (
                  <tr key={batchKey(plan)}>
                    <td>#{plan.meterId.toString()}</td>
                    <td><code>{plan.customer ? formatAddress(plan.customer) : "—"}</code></td>
                    <td><ReferenceCell plan={plan} /></td>
                    <td>{plan.startIndex.toString()} → {plan.endIndex.toString()}</td>
                    <td className="ui-align-end">{formatKwh(plan.consumptionWh ?? 0n)}</td>
                    <td className="ui-align-end">{formatValue(plan.estimatedAmountWei ?? 0n)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={5}><strong>Total estimado</strong></td><td className="ui-align-end"><strong>{formatValue(totalEstimated)}</strong><BrlEquivalent amountWei={totalEstimated} /></td></tr></tfoot>
            </table>
          </div>
          <p className="ui-muted">Vencimento: {dueText.slice(0, 10).split("-").reverse().join("/")} {dueText.slice(11)}</p>
          <section aria-label="Equivalente aproximado do lote em reais" className="batch-quote">
            <p>
              Tarifa vigente: {snapshot.tariffWeiPerWh.toString()} wei/Wh
              <BrlEquivalent amountWei={snapshot.tariffWeiPerWh * 1000n} unit="/kWh" />
            </p>
            <p className="ui-muted">
              Equivalente do total calculado com a cotação de referência disponível no momento desta visualização. Uma
              cotação nova pode mudar o valor em R$, nunca o valor em ETH das cobranças.
            </p>
            <QuoteReference amountWei={totalEstimated} />
          </section>
        </>
      )}

      {stage === "run" && (
        <>
          <div className="batch-progress" aria-live="polite">
            <progress max={items.length || 1} value={processed} />
            <span>{processed} de {plural(items.length, "processado", "processados")} · {plural(summary.confirmed, "criada", "criadas")}{summary.alreadyBilled ? ` · ${plural(summary.alreadyBilled, "já faturada", "já faturadas")}` : ""}{summary.recoverable ? ` · ${plural(summary.recoverable, "falha recuperável", "falhas recuperáveis")}` : ""}{summary.definitive ? ` · ${plural(summary.definitive, "falha definitiva", "falhas definitivas")}` : ""}</span>
          </div>
          <ul className="batch-results">
            {items.map((item) => <ResultRow item={item} key={batchKey(item.plan)} />)}
          </ul>
        </>
      )}
    </Dialog>
  );
}

const runningLabels = {
  preparing: "Validando…",
  "awaiting-wallet": "Aguardando aprovação…",
  submitted: "Enviada, aguardando confirmação…",
  confirming: "Aguardando confirmação…"
};

function ResultRow({ item }: { item: BatchItem }) {
  const { status, plan } = item;
  const badge = status.state === "confirmed" ? <Badge tone="success">Criada #{status.billId.toString()}</Badge>
    : status.state === "already-billed" ? <Badge tone="neutral">Já faturada</Badge>
    : status.state === "failed" ? <Badge tone={status.failure.recoverable ? "warning" : "danger"}>{status.failure.recoverable ? "Falha recuperável" : "Falha definitiva"}</Badge>
    : status.state === "running" ? <Badge tone="info">Em andamento</Badge>
    : status.state === "cancelled" ? <Badge tone="neutral">Interrompida</Badge>
    : <Badge tone="neutral">Na fila</Badge>;
  const detail = status.state === "confirmed" ? "Confirmada."
    : status.state === "already-billed" ? status.note
    : status.state === "failed" ? status.failure.message
    : status.state === "running" ? runningLabels[status.phase]
    : status.state === "cancelled" ? "Não enviada; pode ser repetida."
    : "Aguardando a vez.";
  const hash = status.state === "confirmed" || status.state === "running" ? status.hash : status.state === "failed" ? status.failure.hash : undefined;
  return (
    <li data-state={status.state}>
      <div>
        <strong>Medidor #{plan.meterId.toString()}</strong>
        <span className="ui-muted">{formatKwh(plan.consumptionWh ?? 0n)} · leituras {plan.startIndex.toString()} → {plan.endIndex.toString()}</span>
      </div>
      <div className="batch-result-status">
        {badge}
        <span>{detail}</span>
        {hash && (
          <span className="step-hash">
            <code title={hash}>{formatBytes32(hash)}</code>
            <CopyButton value={hash} />
          </span>
        )}
      </div>
    </li>
  );
}

