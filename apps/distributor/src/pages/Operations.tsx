import { useCallback, useEffect, useState } from "react";
import { History } from "lucide-react";
import { Badge, Button, CopyButton, DataTable, EmptyState, Notice, PageHeader, Section, formatAddress, type Column, type Tone, Skeleton } from "@tcc/ui";
import { formatDateTime } from "../auth/format";
import { PERMISSIONS } from "../auth/permissions";
import { useSession } from "../auth/session";
import { classifyFailure } from "../blockchain/errors";

type OperationState = "pending" | "submitted" | "confirmed" | "failed" | "unknown";

interface Operation {
  id: string;
  kind: string;
  state: OperationState;
  requestedByUsername: string;
  params: Record<string, unknown>;
  txHash: string | null;
  blockNumber: number | null;
  result: Record<string, unknown> | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
}

const PAGE_SIZE = 50;

const kindLabels: Record<string, string> = {
  register_meter: "Cadastro de medidor",
  set_meter_customer: "Associação de cliente",
  propose_meter_customer: "Proposta de troca de cliente",
  apply_meter_customer_change: "Troca de cliente aplicada",
  cancel_meter_customer_change: "Troca de cliente cancelada",
  activate_meter: "Ativação de medidor",
  deactivate_meter: "Desativação de medidor",
  set_meter_firmware_version: "Versão do firmware informada",
  clear_tamper: "Regularização de violação",
  create_bill: "Cobrança criada",
  cancel_bill: "Cobrança cancelada",
  set_tariff: "Tarifa alterada",
  authorize_operator: "Operador autorizado",
  revoke_operator: "Operador revogado"
};

const stateLabels: Record<OperationState, { label: string; tone: Tone }> = {
  pending: { label: "Pendente", tone: "neutral" },
  submitted: { label: "Enviada", tone: "info" },
  confirmed: { label: "Confirmada", tone: "success" },
  failed: { label: "Falhou", tone: "danger" },
  unknown: { label: "Resultado desconhecido", tone: "warning" }
};

function describe(operation: Operation): string {
  const { params, result } = operation;
  const meter = params.meterId !== undefined ? `medidor #${String(params.meterId)}` : "";
  switch (operation.kind) {
    case "register_meter":
      return `${String(params.deviceId)}${result?.meterId !== undefined ? ` → medidor #${String(result.meterId)}` : ""}`;
    case "create_bill":
      return `${meter}, leituras ${String(params.startReadingIndex)} a ${String(params.endReadingIndex)}${result?.billId !== undefined ? ` → cobrança #${String(result.billId)}` : ""}`;
    case "cancel_bill":
      return `cobrança #${String(params.billId)}`;
    case "set_tariff":
      return `${String(params.weiPerWh)} wei por Wh`;
    case "authorize_operator":
    case "revoke_operator":
      return formatAddress(String(params.address));
    default:
      return meter;
  }
}

export function Operations() {
  const { api, can } = useSession();
  const [kind, setKind] = useState("");
  const [state, setState] = useState("");
  const [operations, setOperations] = useState<Operation[]>([]);
  const [exhausted, setExhausted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState<string | null>(null);
  const all = can(PERMISSIONS.operationsReadAll);

  // `before` é a paginação da API (instante da última linha recebida). Trocar o filtro recomeça do mais recente.
  const load = useCallback(async (before?: string, isCurrent: () => boolean = () => true) => {
    setLoading(true);
    setError("");
    try {
      const page = await api.get<Operation[]>("/v1/operations", { params: { kind: kind || undefined, state: state || undefined, before, limit: PAGE_SIZE } });
      if (!isCurrent()) return;
      setOperations((current) => (before === undefined ? page : [...current, ...page]));
      setExhausted(page.length < PAGE_SIZE);
    } catch (failure) {
      if (isCurrent()) setError(classifyFailure(failure).message);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [api, kind, state]);

  useEffect(() => {
    let current = true;
    void load(undefined, () => current);
    return () => { current = false; };
  }, [load]);

  // Consultar uma operação em aberto faz a API conferir a rede antes de responder (sem reenviar nada).
  async function recheck(id: string) {
    setChecking(id);
    setError("");
    try {
      const fresh = await api.get<Operation>(`/v1/operations/${id}`);
      setOperations((current) => current.map((operation) => (operation.id === id ? fresh : operation)));
    } catch (failure) {
      setError(classifyFailure(failure).message);
    } finally {
      setChecking(null);
    }
  }

  const columns: Array<Column<Operation>> = [
    { key: "when", header: "Quando", render: (operation) => <span className="ui-nowrap">{formatDateTime(operation.createdAt)}</span>, sortValue: (operation) => operation.createdAt },
    { key: "kind", header: "Operação", render: (operation) => kindLabels[operation.kind] ?? operation.kind, sortValue: (operation) => operation.kind },
    ...(all ? [{ key: "who", header: "Solicitante", render: (operation: Operation) => <code>{operation.requestedByUsername}</code>, sortValue: (operation: Operation) => operation.requestedByUsername }] : []),
    { key: "detail", header: "Detalhe", priority: "low", render: (operation) => (
      <>
        {describe(operation)}
        {operation.state === "failed" && <div className="ui-field-error">{operation.errorMessage ?? operation.errorCode}</div>}
      </>
    ) },
    { key: "state", header: "Estado", info: "Pendente: ainda não enviada. Enviada: aguardando o registro. Confirmada: gravada. Falhou: recusada ou descartada; repita a operação. Resultado desconhecido: enviada sem confirmação; o portal volta a conferir sem enviar de novo.", render: (operation) => <Badge tone={stateLabels[operation.state].tone}>{stateLabels[operation.state].label}</Badge>, sortValue: (operation) => operation.state },
    { key: "tx", header: "Transação", render: (operation) => operation.txHash
      ? <><code title={operation.txHash}>{formatAddress(operation.txHash)}</code> <CopyButton label="Copiar código da transação" value={operation.txHash} /></>
      : <span className="ui-muted">—</span> },
    { key: "actions", header: "", render: (operation) => ["pending", "submitted", "unknown"].includes(operation.state) && (
      <Button disabled={checking === operation.id} onClick={() => void recheck(operation.id)} size="sm" variant="ghost">
        {checking === operation.id ? "Conferindo…" : "Conferir na rede"}
      </Button>
    ) }
  ];

  return (
    <>
      <PageHeader
        description={all
          ? "Quem pediu cada operação, o que foi pedido e a transação correspondente."
          : "As operações que você pediu, com o resultado e a transação correspondente."}
        title="Operações"
      />
      <div className="filter-row">
        <div className="ui-field">
          <label htmlFor="operations-kind">Operação</label>
          <select id="operations-kind" onChange={(event) => setKind(event.target.value)} value={kind}>
            <option value="">Todas</option>
            {Object.entries(kindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="ui-field">
          <label htmlFor="operations-state">Estado</label>
          <select id="operations-state" onChange={(event) => setState(event.target.value)} value={state}>
            <option value="">Todos</option>
            {Object.entries(stateLabels).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
      </div>
      {error && <Notice title="Não foi possível carregar as operações" tone="danger">{error}</Notice>}
      <Section flush>
        <DataTable
          caption="Operações pedidas pelo portal"
          columns={columns}
          empty={loading ? <Skeleton label="Carregando operações…" lines={4} /> : <EmptyState icon={<History size={20} />} title="Nenhuma operação com este filtro" />}
          initialSort={{ key: "when", direction: "desc" }}
          rowKey={(operation) => operation.id}
          rows={operations}
        />
      </Section>
      {!exhausted && operations.length > 0 && (
        <Button disabled={loading} onClick={() => void load(operations[operations.length - 1].createdAt)} variant="secondary">
          {loading ? "Carregando…" : "Carregar operações mais antigas"}
        </Button>
      )}
    </>
  );
}
