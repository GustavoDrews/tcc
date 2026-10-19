import type { Bill } from "@tcc/types/src/index";
import { FileText } from "lucide-react";
import {
  Badge,
  BrlEquivalent,
  Button,
  EmptyState,
  Metric,
  PageHeader,
  Section,
  billState,
  billStateLabels,
  formatDate,
  formatDay,
  formatValue,
  formatKwh,
  nowSeconds
} from "@tcc/ui";
import { canOfferPayment, summarizeBills } from "../blockchain/customer";
import type { CustomerContext } from "../blockchain/registry";
import type { ConnectedWallet } from "../blockchain/wallet";
import { monthLabel, monthOf, summarizeMonth } from "../consumption/monthly";

interface HomeProps {
  context: CustomerContext;
  wallet: ConnectedWallet;
  chainId: number;
  paying: boolean;
  onPay: (bill: Bill) => void;
  onStatement: (bill: Bill) => void;
  onNavigate: (page: "consumption" | "bills") => void;
}

export function Home({ context, wallet, chainId, paying, onPay, onStatement, onNavigate }: HomeProps) {
  const now = nowSeconds();
  const month = monthOf(now);
  const monthly = context.meters.map((view) => summarizeMonth(view.readings, month));
  const withValue = monthly.filter((entry) => entry.consumptionWh !== null);
  const monthTotal = withValue.reduce((total, entry) => total + (entry.consumptionWh ?? 0n), 0n);
  const lastReading = context.meters.flatMap((view) => view.readings).reduce<bigint | null>(
    (latest, reading) => (latest === null || reading.timestamp > latest ? reading.timestamp : latest), null);
  const summary = summarizeBills(context.bills);
  const open = context.bills.filter((bill) => !bill.paid).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1));
  const next = open[0];

  return (
    <>
      <PageHeader description={`${context.meters.length} medidor(es) associado(s) a esta carteira.`} title="Início" />
      <div className="home-grid">
        <Section title={`Consumo em ${monthLabel(month, true)}`}>
          {context.meters.length === 0 ? (
            <EmptyState title="Nenhum medidor associado">A distribuidora precisa associar um medidor à sua carteira.</EmptyState>
          ) : (
            <>
              <p className="hero-value">{withValue.length ? formatKwh(monthTotal) : "—"}</p>
              <p className="ui-muted">
                {withValue.length
                  ? `${monthly.some((entry) => entry.partial) ? "Parcial · " : ""}diferença entre contadores no mês${context.meters.length > 1 ? ", todos os medidores" : ""}`
                  : "Nenhuma leitura registrada neste mês até agora."}
              </p>
              <p className="ui-muted">Última leitura: {lastReading ? formatDate(lastReading) : "sem leituras"}</p>
              <Button onClick={() => onNavigate("consumption")} size="sm" variant="ghost">Ver consumo mensal</Button>
            </>
          )}
        </Section>

        <Section title="Próxima cobrança">
          {next ? (
            <div className="next-bill">
              <div className="next-bill-head">
                <strong>Cobrança #{next.id.toString()}</strong>
                <Badge tone={billStateLabels[billState(next, now)].tone}>{billStateLabels[billState(next, now)].label}</Badge>
              </div>
              <p className="hero-value">{formatValue(next.amountWei)}</p>
              <BrlEquivalent amountWei={next.amountWei} />
              <p className="ui-muted">Vencimento {formatDay(next.dueDate)} · {formatKwh(next.consumptionWh)}</p>
              <div className="row-actions">
                <Button disabled={paying || !canOfferPayment(next, wallet, chainId)} onClick={() => onPay(next)} variant="primary">Pagar</Button>
                <Button icon={<FileText aria-hidden size={15} />} onClick={() => onStatement(next)}>Segunda via</Button>
              </div>
            </div>
          ) : (
            <EmptyState title="Nenhuma cobrança em aberto" />
          )}
        </Section>
      </div>
      <div className="metric-row metric-row-boxed">
        <Metric label="Em aberto" value={summary.pendingCount} hint={formatValue(summary.pendingTotalWei)} />
        <Metric label="Pagas" value={summary.paidCount} hint={formatValue(summary.paidTotalWei)} />
        <Metric label="Medidores ativos" value={`${context.meters.filter(({ meter }) => meter.active).length} de ${context.meters.length}`} />
      </div>
      {open.length > 1 && (
        <p className="footnote"><button className="ui-link-button" onClick={() => onNavigate("bills")} type="button">Ver todas as {open.length} cobranças em aberto</button></p>
      )}
    </>
  );
}
