import type { CustomerContext } from "../blockchain/registry";
import { consumptionSegments, summarizeBills, totalConsumptionWh } from "../blockchain/customer";
import { formatAddress, formatEth, formatWei, formatWh } from "../utils/format";

interface DashboardProps {
  account: string;
  context: CustomerContext;
  loading: boolean;
  onRefresh: () => void;
}

export function Dashboard({ account, context, loading, onRefresh }: DashboardProps) {
  const summary = summarizeBills(context.bills);
  const consumption = context.meters.reduce(
    (total, { readings }) => total + totalConsumptionWh(consumptionSegments(readings)),
    0n
  );
  const activeMeters = context.meters.filter(({ meter }) => meter.active).length;

  const cards = [
    { label: "Carteira conectada", value: formatAddress(account) },
    { label: "Medidores", value: context.meters.length },
    { label: "Medidores ativos", value: activeMeters },
    { label: "Consumo entre leituras", value: formatWh(consumption) },
    { label: "Cobranças pendentes", value: summary.pendingCount },
    { label: "Cobranças pagas", value: summary.paidCount },
    { label: "Total pendente", value: `${formatWei(summary.pendingTotalWei)} (${formatEth(summary.pendingTotalWei)})` },
    { label: "Total pago", value: formatWei(summary.paidTotalWei) }
  ];

  return (
    <>
      <div className="page-heading">
        <div><p className="eyebrow">Minha conta</p><h1>Dashboard</h1></div>
        <button className="button button-secondary" disabled={loading} onClick={onRefresh}>
          {loading ? "Atualizando…" : "Atualizar"}
        </button>
      </div>
      {context.meters.length === 0 && (
        <section className="panel"><p className="muted">Nenhum medidor associado a esta carteira.</p></section>
      )}
      {context.bills.length === 0 && (
        <section className="panel"><p className="muted">Nenhuma cobrança encontrada.</p></section>
      )}
      <div className="stats-grid">
        {cards.map((card) => (
          <article className="stat-card" key={card.label}>
            <span>{card.label}</span>
            <strong>{card.value}</strong>
          </article>
        ))}
      </div>
    </>
  );
}
