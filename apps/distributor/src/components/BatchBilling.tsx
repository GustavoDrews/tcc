import { useEffect, useMemo, useRef, useState } from "react";
import { Layers } from "lucide-react";
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Field,
  Notice,
  Stepper,
  formatAddress,
  formatBytes32,
  formatDay,
  formatValue,
  formatKwh,
  type Column
} from "@tcc/ui";
import type { AdminActions } from "../App";
import type { RegistrySnapshot } from "../blockchain/registry";
import {
  batchKey,
  ineligibilityLabels,
  planNextBill,
  prepareRetry,
  runBatch,
  summarizeBatch,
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
  if (time <= nowMs) return { error: "O vencimento precisa ser futuro (o contrato rejeita InvalidDueDate)." };
  return { dueDate: BigInt(Math.floor(time / 1000)) };
}

const warningLabels = { inactive: "Medidor inativo", tamper: "Tamper detectado" };

function periodLabel(plan: BillPlan): string {
  return plan.start && plan.end && plan.endIndex > plan.startIndex
    ? `${formatDay(plan.start.timestamp)} – ${formatDay(plan.end.timestamp)}`
    : "—";
}

export function BatchBilling({ open, snapshot, actions, disabled, onClose }: BatchBillingProps) {
  const [stage, setStage] = useState<Stage>("select");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dueText, setDueText] = useState(defaultDueDate);
  const [dueError, setDueError] = useState("");
  const [items, setItems] = useState<BatchItem[]>([]);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  const stopRef = useRef(false);
  const dueRef = useRef<bigint>(0n);

  const plans = useMemo(
    () => snapshot.meters.map((view) => planNextBill(view, snapshot.bills, snapshot.tariffWeiPerWh)),
    [snapshot]
  );
  const eligible = plans.filter((plan) => plan.eligible);

  useEffect(() => {
    if (!open) return;
    setStage("select");
    setSelected(new Set());
    setItems([]);
    setDueText(defaultDueDate());
    setDueError("");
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
    { key: "period", header: "Período", render: (plan) => <span className="nowrap">{periodLabel(plan)}</span> },
    { key: "readings", header: "Leituras", priority: "low", render: (plan) => plan.endIndex > plan.startIndex ? `${plan.startIndex} → ${plan.endIndex}` : "—" },
    { key: "consumption", header: "Consumo", align: "end", render: (plan) => plan.consumptionWh === null ? "—" : formatKwh(plan.consumptionWh), sortValue: (plan) => plan.consumptionWh },
    { key: "amount", header: "Valor estimado", align: "end", render: (plan) => plan.estimatedAmountWei === null ? "—" : formatValue(plan.estimatedAmountWei), sortValue: (plan) => plan.estimatedAmountWei },
    {
      key: "eligibility",
      header: "Elegibilidade",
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
      <span className="footer-count" aria-live="polite">{selectedPlans.length} selecionado(s) de {eligible.length} elegível(is)</span>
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
        Revisar {selectedPlans.length || ""} cobrança(s)
      </Button>
    </>
  ) : stage === "review" ? (
    <>
      <Button onClick={() => setStage("select")} variant="ghost">Alterar seleção</Button>
      <Button disabled={disabled} onClick={start} variant="primary">Confirmar e gerar {selectedPlans.length} cobrança(s)</Button>
    </>
  ) : (
    <>
      {running && <Button onClick={() => { stopRef.current = true; }} variant="danger">Interromper restantes</Button>}
      {!running && summary.recoverable > 0 && (
        <Button disabled={disabled} onClick={() => void retry()} variant="primary">Repetir {summary.recoverable} recuperável(is)</Button>
      )}
      {!running && <Button onClick={onClose}>Fechar</Button>}
    </>
  );

  return (
    <Dialog
      description="Uma transação createBill por medidor, cada uma com aprovação própria na carteira. Não é uma operação atômica."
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
            <Field error={dueError} hint="Aplicado a todas as cobranças deste lote." id="batch-due" label="Vencimento" required>
              <input onChange={(event) => { setDueText(event.target.value); setDueError(""); }} type="datetime-local" value={dueText} />
            </Field>
            <p className="ui-muted">
              Período de cada medidor: da leitura final da última cobrança (ou da primeira leitura) até a leitura mais recente.
              Valores são estimativas com a tarifa vigente ({snapshot.tariffWeiPerWh.toString()} wei/Wh); o contrato calcula e grava o valor oficial.
            </p>
          </div>
          <DataTable
            caption="Medidores para cobrança em lote"
            columns={selectColumns}
            empty={<EmptyState icon={<Layers size={20} />} title="Nenhum medidor registrado" />}
            filter={{ label: "Elegibilidade", options: [{ value: "eligible", label: "Somente elegíveis" }, { value: "ineligible", label: "Somente inelegíveis" }], predicate: (plan, value) => (value === "eligible") === plan.eligible }}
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
          <Notice tone="info" title={`${selectedPlans.length} transação(ões) independentes`}>
            A carteira pedirá uma aprovação por medidor, em sequência. Cada cobrança só é considerada criada após
            confirmação on-chain; falhas individuais não desfazem as já confirmadas.
          </Notice>
          <div className="ui-table-scroll">
            <table className="ui-table">
              <thead><tr><th>Medidor</th><th>Cliente</th><th>Período</th><th>Leituras</th><th className="ui-align-end">Consumo</th><th className="ui-align-end">Valor estimado</th></tr></thead>
              <tbody>
                {selectedPlans.map((plan) => (
                  <tr key={batchKey(plan)}>
                    <td>#{plan.meterId.toString()}</td>
                    <td><code>{plan.customer ? formatAddress(plan.customer) : "—"}</code></td>
                    <td>{periodLabel(plan)}</td>
                    <td>{plan.startIndex.toString()} → {plan.endIndex.toString()}</td>
                    <td className="ui-align-end">{formatKwh(plan.consumptionWh ?? 0n)}</td>
                    <td className="ui-align-end">{formatValue(plan.estimatedAmountWei ?? 0n)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={5}><strong>Total estimado</strong></td><td className="ui-align-end"><strong>{formatValue(totalEstimated)}</strong></td></tr></tfoot>
            </table>
          </div>
          <p className="ui-muted">Vencimento: {dueText.replace("T", " ")}</p>
        </>
      )}

      {stage === "run" && (
        <>
          <div className="batch-progress" aria-live="polite">
            <progress max={items.length || 1} value={processed} />
            <span>{processed} de {items.length} processado(s) · {summary.confirmed} criada(s){summary.alreadyBilled ? ` · ${summary.alreadyBilled} já faturada(s)` : ""}{summary.recoverable ? ` · ${summary.recoverable} recuperável(is)` : ""}{summary.definitive ? ` · ${summary.definitive} com falha definitiva` : ""}</span>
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
  preparing: "Simulando no contrato…",
  "awaiting-wallet": "Aguardando aprovação na carteira…",
  submitted: "Enviada, aguardando bloco…",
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
  const detail = status.state === "confirmed" ? "Confirmada on-chain."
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
        {hash && <code title={hash}>{formatBytes32(hash)}</code>}
      </div>
    </li>
  );
}

