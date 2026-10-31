import type { Bill } from "@tcc/types/src/index";
import { ChartColumn, FileText, Gauge, ReceiptText } from "lucide-react";
import {
  Badge,
  BrlEquivalent,
  Button,
  EmptyState,
  BarChart,
  InfoTip,
  PageHeader,
  Section,
  Quantity,
  billState,
  billStateLabels,
  formatDate,
  formatDay,
  formatValue,
  formatKwh,
  isBillOpen,
  nowSeconds,
  plural
} from "@tcc/ui";
import { canOfferPayment, summarizeBills } from "../blockchain/customer";
import type { CustomerContext } from "../blockchain/registry";
import type { ConnectedWallet } from "../blockchain/wallet";
import { monthLabel, monthOf, monthlyHistory, summarizeMonth } from "../consumption/monthly";
import { pendingTransferCount } from "../transfer/transfer";

interface HomeProps {
  context: CustomerContext;
  wallet: ConnectedWallet;
  chainId: number;
  paying: boolean;
  onPay: (bill: Bill) => void;
  onStatement: (bill: Bill) => void;
  onNavigate: (page: "consumption" | "bills" | "meter") => void;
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
  const open = context.bills.filter(isBillOpen).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1));
  const next = open[0];

  const activeMeters = context.meters.filter(({ meter }) => meter.active).length;
  const pending = pendingTransferCount(context.meters);
  // Tendência só com um medidor: o mesmo histórico da página Consumo, sem somar medidores aqui.
  const trend = context.meters.length === 1 ? monthlyHistory(context.meters[0].readings, month).slice(-6) : [];

  return (
    <>
      <PageHeader description={`${plural(context.meters.length, "medidor associado", "medidores associados")} a esta carteira.`} title="Início" />
      <div className="home-summary">
        <section aria-labelledby="home-consumption" className="summary-block">
          <h2 id="home-consumption"><ChartColumn aria-hidden size={18} strokeWidth={1.75} />Consumo em {monthLabel(month, true)}</h2>
          {context.meters.length === 0 ? (
            <EmptyState title="Nenhum medidor associado">A distribuidora precisa associar um medidor à sua carteira.</EmptyState>
          ) : (
            <>
              <p className="hero-value">{withValue.length ? <Quantity value={formatKwh(monthTotal)} /> : "—"}</p>
              <p className="ui-muted ui-with-tip">
                {withValue.length
                  ? `${monthly.some((entry) => entry.partial) ? "Parcial · " : ""}${context.meters.length > 1 ? "Soma de todos os medidores" : "Até a última leitura"}`
                  : "Nenhuma leitura registrada neste mês até agora."}
                {withValue.length > 0 && (
                  <InfoTip label="Consumo do mês">
                    A última leitura do mês menos a última leitura antes dele. “Parcial”: o medidor começou a medir neste mês, sem leitura anterior para comparar.
                  </InfoTip>
                )}
              </p>
              <div className="summary-actions">
                <Button onClick={() => onNavigate("consumption")} size="sm">Ver consumo mensal</Button>
              </div>
            </>
          )}
        </section>

        <section aria-labelledby="home-next-bill" className="summary-block summary-block-main">
          <h2 id="home-next-bill"><ReceiptText aria-hidden size={18} strokeWidth={1.75} />Próxima cobrança</h2>
          {next ? (
            <>
              <div className="next-bill-head">
                <span>Cobrança #{next.id.toString()} · vence em {formatDay(next.dueDate)}</span>
                <Badge tone={billStateLabels[billState(next, now)].tone}>{billStateLabels[billState(next, now)].label}</Badge>
              </div>
              <p className="hero-value"><Quantity value={formatValue(next.amountWei)} /></p>
              <p className="ui-muted ui-with-tip">
                <BrlEquivalent amountWei={next.amountWei} />
                <InfoTip label="Valor da cobrança">
                  O valor devido é em ETH, a moeda usada neste sistema de demonstração. O valor em reais é só uma referência, calculado pela cotação do momento.
                </InfoTip>
              </p>
              <p className="ui-muted">Período de {formatDay(next.periodStart)} a {formatDay(next.periodEnd)} · {formatKwh(next.consumptionWh)}</p>
              <div className="summary-actions">
                <Button disabled={paying || !canOfferPayment(next, wallet, chainId)} onClick={() => onPay(next)} variant="primary">Pagar esta cobrança</Button>
                <Button icon={<FileText aria-hidden size={15} />} onClick={() => onStatement(next)}>Segunda via</Button>
              </div>
              {/* A próxima cobrança não é a dívida inteira: com mais de uma em aberto, o total aparece separado. */}
              <p className="open-total">
                {summary.pendingCount > 1 ? (
                  <>
                    Total em aberto: <strong>{formatValue(summary.pendingTotalWei)}</strong> em {summary.pendingCount} cobranças.{" "}
                    <button className="ui-link-button" onClick={() => onNavigate("bills")} type="button">Ver cobranças</button>
                  </>
                ) : "Esta é a única cobrança em aberto."}
              </p>
            </>
          ) : (
            <EmptyState title="Nenhuma cobrança em aberto">Quando a distribuidora emitir uma cobrança, ela aparece aqui.</EmptyState>
          )}
        </section>

        <section aria-labelledby="home-meter" className="summary-block">
          <h2 id="home-meter"><Gauge aria-hidden size={18} strokeWidth={1.75} />{context.meters.length > 1 ? "Medidores" : "Medidor"}</h2>
          <dl className="summary-facts">
            <div><dt>Ativos</dt><dd>{activeMeters} de {context.meters.length}</dd></div>
            <div><dt>Última leitura</dt><dd>{lastReading ? formatDate(lastReading) : "Sem leituras"}</dd></div>
            <div><dt>Transferência aguardando sua resposta<InfoTip label="Transferência">A distribuidora pode propor passar o medidor para outra carteira. Você pode aceitar no portal; sem aceite, a troca só vale depois de 7 dias de aviso.</InfoTip></dt><dd>{pending === 0 ? "Nenhuma" : plural(pending, "medidor", "medidores")}</dd></div>
          </dl>
          <div className="summary-actions">
            <Button onClick={() => onNavigate("meter")} size="sm">{pending > 0 ? "Ver transferência" : "Ver medidor"}</Button>
          </div>
        </section>
      </div>
      {trend.filter((entry) => entry.consumptionWh !== null).length > 1 && (
        <Section
          actions={<Button onClick={() => onNavigate("consumption")} size="sm" variant="ghost">Ver histórico</Button>}
          title="Últimos meses"
        >
          <BarChart
            data={trend.map((entry) => ({
              key: entry.id,
              label: monthLabel(entry.key),
              value: entry.consumptionWh === null ? null : Number(entry.consumptionWh) / 1000,
              display: entry.consumptionWh === null ? "" : formatKwh(entry.consumptionWh)
            }))}
            highlightKey={trend.at(-1)?.id}
            title="Consumo dos últimos meses"
            unit="kWh"
          />
        </Section>
      )}
      <p className="ui-muted home-paid">Já pagas: {plural(summary.paidCount, "cobrança", "cobranças")}, {formatValue(summary.paidTotalWei)}.</p>
    </>
  );
}
