import type { Bill } from "@tcc/types/src/index";
import { CircleCheck } from "lucide-react";
import { Badge, BrlEquivalent, Button, EmptyState, Metric, PageHeader, Section, billState, formatValue, isBillOpen, nowSeconds } from "@tcc/ui";
import type { MeterView, RegistrySnapshot } from "../blockchain/registry";
import { issueExplanations, meterStatus, statusSummary } from "../meters/meterStatus";

interface DashboardProps {
  meters: MeterView[];
  bills: Bill[];
  snapshot: RegistrySnapshot | null;
  loading: boolean;
  onNavigate: (page: "meters" | "bills") => void;
}

export function Dashboard({ meters, bills, snapshot, loading, onNavigate }: DashboardProps) {
  const statuses = meters.map((view) => ({ view, status: meterStatus(view) }));
  const operational = statuses.filter(({ status }) => status.operational).length;
  const attention = statuses.filter(({ status }) => !status.operational || status.tamper);
  const now = nowSeconds();
  // Canceladas não são pendência nem receita; continuam só no histórico da página de cobranças.
  const pending = bills.filter(isBillOpen);
  const overdue = pending.filter((bill) => billState(bill, now) === "overdue");
  const pendingWei = pending.reduce((total, bill) => total + bill.amountWei, 0n);
  const paid = bills.filter((bill) => bill.paid);
  const paidWei = paid.reduce((total, bill) => total + bill.amountWei, 0n);

  return (
    <>
      <PageHeader title="Visão geral" description="Medidores que precisam de ação, cobranças em aberto e tarifa vigente." />
      <Section
        actions={<Button onClick={() => onNavigate("meters")} size="sm" variant="ghost">Ver medidores</Button>}
        description="Medidores que não aceitam leituras hoje ou que registraram violação."
        title="Requer atenção"
      >
        {attention.length === 0 ? (
          <EmptyState icon={<CircleCheck size={20} />} title={loading ? "Carregando medidores…" : meters.length ? "Todos os medidores estão operacionais" : "Nenhum medidor registrado"} />
        ) : (
          <ul className="attention-list">
            {attention.map(({ view, status }) => {
              const summary = statusSummary(status);
              return (
                <li key={view.meter.id.toString()}>
                  <strong>Medidor #{view.meter.id.toString()}</strong>
                  <Badge tone={summary.tone}>{summary.label}</Badge>
                  <span className="ui-muted">{status.issues.map((issue) => issueExplanations[issue]).join(" ") || "Violação registrada; o alerta é permanente."}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <div className="metric-strip">
        <Metric label="Medidores operacionais" value={loading ? "…" : `${operational} de ${meters.length}`} hint="Ativo, com versão de firmware liberada e dispositivo ativado" />
        <Metric label="Requerem atenção" tone={attention.length ? "warning" : undefined} value={loading ? "…" : attention.length} hint="Configuração pendente, inativo ou com violação" />
        <Metric label="Cobranças em aberto" value={loading ? "…" : pending.length} hint={<>{formatValue(pendingWei)}{overdue.length ? ` · ${overdue.length} vencida(s)` : ""}{!loading && <BrlEquivalent amountWei={pendingWei} />}</>} tone={overdue.length ? "danger" : undefined} />
        <Metric label="Recebido" value={loading ? "…" : formatValue(paidWei)} hint={<>{paid.length} cobrança(s) paga(s){!loading && <BrlEquivalent amountWei={paidWei} />}</>} />
        <Metric label="Tarifa vigente" value={snapshot ? snapshot.tariffWeiPerWh.toLocaleString("pt-BR") : "…"} hint="wei por Wh · aplicada a novas cobranças" />
      </div>
    </>
  );
}
