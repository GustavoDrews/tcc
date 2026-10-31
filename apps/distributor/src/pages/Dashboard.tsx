import type { ReactNode } from "react";
import type { Bill } from "@tcc/types/src/index";
import { CircleAlert, CircleCheck } from "lucide-react";
import { Badge, BrlEquivalent, Button, EmptyState, Metric, PageHeader, Section, Skeleton, billState, formatValue, isBillOpen, nowSeconds, plural } from "@tcc/ui";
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

  // Enquanto carrega, o valor vira uma barra; sem dados e sem carga em andamento (falha), vira "—".
  const dash = <span aria-hidden>—</span>;
  const wait = <span aria-hidden className="ui-skeleton-line ui-skeleton-inline" />;
  const show = (value: ReactNode) => (loading ? wait : snapshot ? value : dash);
  const failed = !loading && !snapshot;

  return (
    <>
      <PageHeader title="Visão geral" description="Medidores que precisam de ação, cobranças em aberto e tarifa vigente." />
      <Section
        actions={<Button onClick={() => onNavigate("meters")} size="sm" variant="ghost">Ver medidores</Button>}
        description="Medidores que não aceitam leituras hoje ou que registraram violação."
        title="Requer atenção"
      >
        {loading && !snapshot ? (
          <Skeleton label="Carregando medidores…" lines={3} />
        ) : failed ? (
          <EmptyState icon={<CircleAlert size={20} />} title="Não foi possível carregar os medidores" tone="error">Tente novamente pelo aviso no topo da página ou atualize os dados.</EmptyState>
        ) : attention.length === 0 ? (
          <EmptyState icon={<CircleCheck size={20} />} title={meters.length ? "Todos os medidores estão operacionais" : "Nenhum medidor registrado"}>
            {meters.length ? "Nenhum medidor inativo, aguardando ativação ou com violação." : "Cadastre o primeiro medidor na tela Medidores."}
          </EmptyState>
        ) : (
          <ul className="attention-list">
            {attention.map(({ view, status }) => {
              const summary = statusSummary(status);
              return (
                <li key={view.meter.id.toString()}>
                  <strong>Medidor #{view.meter.id.toString()}</strong>
                  <Badge tone={summary.tone}>{summary.label}</Badge>
                  <span className="ui-muted">{status.issues.map((issue) => issueExplanations[issue]).join(" ") || "Violação registrada. O alerta permanece até a regularização."}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <div className="metric-strip">
        <Metric info="Ativos e com a chave de assinatura registrada: as leituras deles são aceitas." label="Medidores operacionais" value={show(`${operational} de ${meters.length}`)} hint="Leituras aceitas" />
        <Metric info="Inativo: desativado, recusa leituras. Aguardando ativação: o dispositivo ainda não registrou a chave. Violação: o medidor avisou adulteração e precisa de vistoria." label="Requerem atenção" tone={attention.length ? "warning" : undefined} value={show(attention.length)} hint="Inativo, aguardando ativação ou com violação" />
        <Metric label="Cobranças em aberto" value={show(pending.length)} hint={<>{formatValue(pendingWei)}{overdue.length ? ` · ${plural(overdue.length, "vencida", "vencidas")}` : ""}{!loading && <BrlEquivalent amountWei={pendingWei} />}</>} tone={overdue.length ? "danger" : undefined} />
        <Metric label="Recebido" value={show(formatValue(paidWei))} hint={<>{plural(paid.length, "cobrança paga", "cobranças pagas")}{!loading && <BrlEquivalent amountWei={paidWei} />}</>} />
        <Metric info="Preço por Wh em wei, a menor fração do ETH (1 ETH = 10¹⁸ wei). Vale para as próximas cobranças; as já emitidas não mudam." label="Tarifa vigente" value={show(snapshot ? snapshot.tariffWeiPerWh.toLocaleString("pt-BR") : "")} hint="wei/Wh" />
      </div>
    </>
  );
}
