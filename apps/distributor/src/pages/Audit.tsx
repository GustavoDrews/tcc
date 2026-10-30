import { useCallback, useEffect, useState } from "react";
import { ScrollText } from "lucide-react";
import { Badge, Button, DataTable, Dialog, EmptyState, Notice, PageHeader, Section, type Column, type Tone, Skeleton } from "@tcc/ui";
import { formatDateTime } from "../auth/format";
import { useSession } from "../auth/session";
import { useApiData } from "../auth/useApiData";
import { classifyFailure } from "../blockchain/errors";

interface AuditEvent {
  id: number;
  occurredAt: string;
  actorUserId: string | null;
  eventType: string;
  outcome: "success" | "denied" | "failure";
  targetType: string | null;
  targetId: string | null;
  requestId: string | null;
  ip: string | null;
  details: Record<string, unknown>;
}

interface UserName {
  id: string;
  username: string;
}

const PAGE_SIZE = 100;

const eventLabels: Record<string, string> = {
  "auth.login.success": "Login realizado",
  "auth.login.failure": "Login recusado",
  "auth.login.blocked": "Login bloqueado (excesso de tentativas)",
  "auth.logout": "Logout",
  "auth.password.changed": "Senha trocada",
  "auth.password.change_failed": "Troca de senha recusada",
  "authz.denied": "Acesso negado",
  "bootstrap.admin_created": "Primeiro administrador criado",
  "governance.confirmed": "Transação do owner registrada",
  "operation.submitted": "Operação enviada à rede",
  "operation.confirmed": "Operação confirmada",
  "operation.failed": "Operação falhou",
  "operation.unknown": "Resultado da operação desconhecido",
  "session.revoked": "Sessão revogada",
  "user.created": "Usuário criado",
  "user.deactivated": "Usuário desativado",
  "user.password_reset": "Senha redefinida",
  "user.reactivated": "Usuário reativado",
  "user.sessions_revoked": "Sessões revogadas",
  "wallet.registered": "Carteira cadastrada"
};

const outcomeLabels: Record<AuditEvent["outcome"], { label: string; tone: Tone }> = {
  success: { label: "Sucesso", tone: "success" },
  denied: { label: "Negado", tone: "warning" },
  failure: { label: "Falha", tone: "danger" }
};

export function Audit() {
  const { api } = useSession();
  const users = useApiData<UserName[]>("/v1/users", { limit: 500 });
  const [eventType, setEventType] = useState("");
  const [outcome, setOutcome] = useState("");
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [exhausted, setExhausted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState<AuditEvent | null>(null);
  const names = new Map((users.data ?? []).map((user) => [user.id, user.username]));

  // `beforeId` é a paginação da API: o menor id já recebido. Trocar o filtro recomeça do mais recente.
  const load = useCallback(async (beforeId?: number, isCurrent: () => boolean = () => true) => {
    setLoading(true);
    setError("");
    try {
      const page = await api.get<AuditEvent[]>("/v1/audit-events", {
        params: { eventType: eventType || undefined, outcome: outcome || undefined, beforeId, limit: PAGE_SIZE }
      });
      if (!isCurrent()) return;
      setEvents((current) => (beforeId === undefined ? page : [...current, ...page]));
      setExhausted(page.length < PAGE_SIZE);
    } catch (failure) {
      if (isCurrent()) setError(classifyFailure(failure).message);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [api, eventType, outcome]);

  useEffect(() => {
    let current = true;
    void load(undefined, () => current);
    return () => { current = false; };
  }, [load]);

  const actor = (event: AuditEvent) => (event.actorUserId ? names.get(event.actorUserId) ?? event.actorUserId.slice(0, 8) : "—");
  const columns: Array<Column<AuditEvent>> = [
    { key: "when", header: "Quando", render: (event) => <span className="ui-nowrap">{formatDateTime(event.occurredAt)}</span>, sortValue: (event) => event.id },
    { key: "event", header: "Evento", render: (event) => <span title={event.eventType}>{eventLabels[event.eventType] ?? event.eventType}</span>, sortValue: (event) => event.eventType },
    { key: "outcome", header: "Resultado", render: (event) => <Badge tone={outcomeLabels[event.outcome].tone}>{outcomeLabels[event.outcome].label}</Badge>, sortValue: (event) => event.outcome },
    { key: "actor", header: "Quem", render: actor, sortValue: actor },
    { key: "target", header: "Alvo", priority: "low", render: (event) => (event.targetType ? `${event.targetType} ${event.targetId ?? ""}`.trim() : "—") },
    { key: "ip", header: "IP", priority: "low", render: (event) => event.ip ?? "—" },
    { key: "details", header: "", render: (event) => <Button onClick={() => setDetail(event)} size="sm" variant="ghost">Detalhes</Button> }
  ];

  return (
    <>
      <PageHeader
        description="Registro de acessos, mudanças de usuários e operações. Só se acrescenta: nenhuma linha é alterada ou apagada."
        title="Auditoria"
      />
      <div className="filter-row">
        <div className="ui-field">
          <label htmlFor="audit-event-type">Evento</label>
          <select id="audit-event-type" onChange={(event) => setEventType(event.target.value)} value={eventType}>
            <option value="">Todos</option>
            {Object.entries(eventLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="ui-field">
          <label htmlFor="audit-outcome">Resultado</label>
          <select id="audit-outcome" onChange={(event) => setOutcome(event.target.value)} value={outcome}>
            <option value="">Todos</option>
            {Object.entries(outcomeLabels).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
      </div>
      {error && <Notice title="Não foi possível carregar a auditoria" tone="danger">{error}</Notice>}
      <Section flush>
        <DataTable
          caption="Eventos de auditoria"
          columns={columns}
          empty={loading ? <Skeleton label="Carregando eventos…" lines={4} /> : <EmptyState icon={<ScrollText size={20} />} title="Nenhum evento com este filtro" />}
          initialSort={{ key: "when", direction: "desc" }}
          rowKey={(event) => String(event.id)}
          rows={events}
          search={{ placeholder: "Buscar na lista carregada", text: (event) => `${eventLabels[event.eventType] ?? event.eventType} ${actor(event)} ${event.targetId ?? ""} ${event.ip ?? ""}` }}
        />
      </Section>
      {!exhausted && events.length > 0 && (
        <Button disabled={loading} onClick={() => void load(events[events.length - 1].id)} variant="secondary">
          {loading ? "Carregando…" : "Carregar eventos mais antigos"}
        </Button>
      )}
      <Dialog
        description={detail ? formatDateTime(detail.occurredAt) : undefined}
        onClose={() => setDetail(null)}
        open={detail !== null}
        size="lg"
        title={detail ? (eventLabels[detail.eventType] ?? detail.eventType) : "Evento"}
      >
        {detail && (
          <>
            <p className="ui-muted">Código <code>{detail.eventType}</code> · requisição <code>{detail.requestId ?? "—"}</code></p>
            <pre className="audit-details">{JSON.stringify(detail.details, null, 2)}</pre>
          </>
        )}
      </Dialog>
    </>
  );
}
