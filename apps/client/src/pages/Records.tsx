import { useEffect, useMemo, useState } from "react";
import { Blocks } from "lucide-react";
import {
  Badge,
  Button,
  CopyButton,
  DataTable,
  EmptyState,
  Notice,
  PageHeader,
  Section,
  csvDecimal,
  formatBytes32,
  formatDate,
  formatKwh,
  type Column,
  type CsvExport,
  type Tone
} from "@tcc/ui";
import type { CustomerMeterView } from "../blockchain/registry";
import { buildRecords, type ChainReadingLog, type Consumption, type HashStatus, type ReadingRecord, type RecordStatus } from "../records/records";

const recordLabels: Record<RecordStatus, { label: string; tone: Tone }> = {
  found: { label: "Registrado", tone: "success" },
  "not-found": { label: "Não localizado", tone: "warning" },
  inconsistent: { label: "Inconsistente", tone: "danger" }
};

const hashLabels: Record<HashStatus, { label: string; tone: Tone; title: string }> = {
  valid: { label: "Confere", tone: "success", title: "O código recalculado neste navegador é igual ao gravado no registro." },
  divergent: { label: "Diverge", tone: "danger", title: "O código recalculado a partir dos campos exibidos é diferente do gravado." },
  unavailable: { label: "Indisponível", tone: "neutral", title: "Não foi possível recalcular o código com os dados recebidos." }
};

function consumptionText(consumption: Consumption): string {
  if (consumption.kind === "first") return "—";
  if (consumption.kind === "decreased") return "Contador regrediu";
  return formatKwh(consumption.wh);
}

function recordTitle(record: ReadingRecord): string {
  if (record.status === "not-found") return "A consulta não encontrou o evento desta leitura; isso não significa, por si só, que a leitura não foi gravada.";
  return record.issue ?? "Evento da leitura localizado no bloco indicado.";
}

type LoadState = { phase: "loading" } | { phase: "error"; message: string } | { phase: "ready"; log: ChainReadingLog };

export function Records({ meters, loadRecords }: { meters: Pick<CustomerMeterView, "meter" | "readings">[]; loadRecords: (meterId: bigint) => Promise<ChainReadingLog> }) {
  const [selectedId, setSelectedId] = useState<string>(meters[0]?.meter.id.toString() ?? "");
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<LoadState>({ phase: "loading" });
  const selected = meters.find((view) => view.meter.id.toString() === selectedId) ?? meters[0];
  const meterId = selected?.meter.id;

  useEffect(() => {
    if (meterId === undefined) return;
    // `active` descarta a resposta de um medidor anterior ou de um componente já desmontado.
    let active = true;
    setState({ phase: "loading" });
    loadRecords(meterId)
      .then((log) => { if (active) setState({ phase: "ready", log }); })
      .catch((error: unknown) => { if (active) setState({ phase: "error", message: error instanceof Error ? error.message : String(error) }); });
    return () => { active = false; };
  }, [loadRecords, meterId, attempt]);

  const result = useMemo(
    () => (selected && state.phase === "ready" ? buildRecords(selected.meter.id, selected.readings, state.log) : null),
    [selected, state]
  );

  const header = (
    <PageHeader
      actions={meters.length > 1 ? (
        <label className="meter-select">
          <span>Medidor</span>
          <select onChange={(event) => setSelectedId(event.target.value)} value={selected?.meter.id.toString()}>
            {meters.map((view) => <option key={view.meter.id.toString()} value={view.meter.id.toString()}>Medidor #{view.meter.id.toString()}</option>)}
          </select>
        </label>
      ) : undefined}
      description="Cada leitura do seu medidor, com o bloco e a transação em que foi gravada, e o código de autenticação conferido neste navegador."
      title="Registros"
    />
  );

  if (!selected) {
    return <>{header}<Section><EmptyState icon={<Blocks size={20} />} title="Nenhum medidor associado a esta carteira">A distribuidora precisa associar um medidor à sua carteira.</EmptyState></Section></>;
  }

  return (
    <>
      {header}
      {state.phase === "loading" && <Section><p className="ui-muted">Consultando os registros…</p></Section>}
      {state.phase === "error" && (
        <Notice action={<Button onClick={() => setAttempt((value) => value + 1)} size="sm">Tentar novamente</Button>} title="Falha de comunicação com o serviço" tone="danger">
          Não foi possível consultar os registros agora. Isso não indica problema nas leituras. Detalhe: {state.message}
        </Notice>
      )}
      {result && (
        <>
          {result.orphanEvents.length > 0 && (
            <Notice title="Dados inconsistentes" tone="warning">
              {result.orphanEvents.length} evento(s) de leitura sem leitura correspondente no contrato (sequência {result.orphanEvents.map((event) => event.sequence.toString()).join(", ")}).
            </Notice>
          )}
          <Section flush>
            <DataTable
              caption={`Registros on-chain do medidor #${selected.meter.id.toString()}`}
              columns={columns}
              empty={<EmptyState icon={<Blocks size={20} />} title="Ainda não há leituras deste medidor" />}
              exportCsv={recordsExport}
              filters={[
                { label: "Registro", options: Object.entries(recordLabels).map(([value, { label }]) => ({ value, label })), predicate: (record, value) => record.status === value },
                { label: "Código", options: Object.entries(hashLabels).map(([value, { label }]) => ({ value, label })), predicate: (record, value) => record.hash === value }
              ]}
              initialSort={{ key: "sequence", direction: "desc" }}
              rowKey={(record) => record.reading.sequence.toString()}
              rows={result.records}
              search={{
                placeholder: "Buscar por bloco, transação ou código",
                text: (record) => [record.event?.blockNumber.toString(), record.event?.transactionHash, record.reading.dataHash].filter(Boolean).join(" ")
              }}
            />
          </Section>
          <p className="footnote">
            Horário da medição: informado pelo medidor na leitura. Horário do bloco: atribuído pela rede ao bloco que contém a transação, não o instante exato do envio.
            Confirmações contam o próprio bloco; nesta rede de demonstração, operada pela distribuidora, não equivalem a consenso descentralizado.
            O código conferido prova que os campos exibidos correspondem ao que foi gravado, não que a medição física esteja correta.
          </p>
        </>
      )}
    </>
  );
}

const columns: Array<Column<ReadingRecord>> = [
  { key: "measured", header: "Medição", render: (record) => formatDate(record.reading.timestamp), sortValue: (record) => record.reading.timestamp },
  { key: "sequence", header: "Seq.", align: "end", priority: "low", render: (record) => record.reading.sequence.toString(), sortValue: (record) => record.reading.sequence },
  {
    key: "block",
    header: "Bloco",
    align: "end",
    render: (record) => record.event
      ? <><strong>#{record.event.blockNumber.toString()}</strong>{record.confirmations !== null && <small className="ui-muted"> · {record.confirmations.toString()} confirmação(ões)</small>}</>
      : "—",
    sortValue: (record) => record.event?.blockNumber
  },
  { key: "blockTime", header: "Horário do bloco", priority: "low", render: (record) => (record.event ? formatDate(record.event.blockTimestamp) : "—"), sortValue: (record) => record.event?.blockTimestamp },
  { key: "counter", header: "Contador", align: "end", render: (record) => formatKwh(record.reading.energyWh), sortValue: (record) => record.reading.energyWh },
  {
    key: "consumption",
    header: "Consumo no período",
    align: "end",
    render: (record) => record.consumption.kind === "decreased"
      ? <Badge title={`O contador caiu ${formatKwh(record.consumption.wh)} em relação à leitura anterior.`} tone="danger">Contador regrediu</Badge>
      : <span title={record.consumption.kind === "first" ? "Primeira leitura: não há leitura anterior para comparar." : undefined}>{consumptionText(record.consumption)}</span>,
    sortValue: (record) => (record.consumption.kind === "ok" ? record.consumption.wh : null)
  },
  { key: "tamper", header: "Violação", priority: "low", render: (record) => (record.reading.tamperDetected ? <Badge tone="danger">Detectada</Badge> : "—"), sortValue: (record) => record.reading.tamperDetected },
  { key: "dataHash", header: "Código", priority: "low", render: (record) => <><code title={record.reading.dataHash}>{formatBytes32(record.reading.dataHash)}</code> <CopyButton label="Copiar" value={record.reading.dataHash} /></> },
  {
    key: "tx",
    header: "Transação",
    priority: "low",
    render: (record) => (record.event ? <><code title={record.event.transactionHash}>{formatBytes32(record.event.transactionHash)}</code> <CopyButton label="Copiar" value={record.event.transactionHash} /></> : "—")
  },
  { key: "status", header: "Registro", render: (record) => <Badge title={recordTitle(record)} tone={recordLabels[record.status].tone}>{recordLabels[record.status].label}</Badge>, sortValue: (record) => record.status },
  { key: "hash", header: "Conferência", render: (record) => <Badge title={hashLabels[record.hash].title} tone={hashLabels[record.hash].tone}>{hashLabels[record.hash].label}</Badge>, sortValue: (record) => record.hash }
];

// Valores completos (hashes inteiros, bloco, Wh exatos) para auditoria fora do navegador.
const recordsExport: CsvExport<ReadingRecord> = {
  fileName: "lumen-registros-onchain",
  columns: [
    { header: "Sequência", value: (record) => record.reading.sequence },
    { header: "Horário da medição", value: (record) => formatDate(record.reading.timestamp) },
    { header: "Bloco", value: (record) => record.event?.blockNumber },
    { header: "Confirmações", value: (record) => record.confirmations ?? undefined },
    { header: "Horário do bloco", value: (record) => (record.event ? formatDate(record.event.blockTimestamp) : "") },
    { header: "Contador (kWh)", value: (record) => csvDecimal(record.reading.energyWh, 3) },
    { header: "Consumo no período (kWh)", value: (record) => (record.consumption.kind === "ok" ? csvDecimal(record.consumption.wh, 3) : consumptionText(record.consumption)) },
    { header: "Violação", value: (record) => (record.reading.tamperDetected ? "Sim" : "Não") },
    { header: "Código (dataHash)", value: (record) => record.reading.dataHash },
    { header: "Transação", value: (record) => record.event?.transactionHash ?? "" },
    { header: "Registro", value: (record) => recordLabels[record.status].label },
    { header: "Observação", value: (record) => record.issue ?? "" },
    { header: "Conferência do código", value: (record) => hashLabels[record.hash].label }
  ]
};
