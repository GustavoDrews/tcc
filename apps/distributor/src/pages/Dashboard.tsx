import type { Bill } from "@tcc/types/src/index";
import type { MeterView } from "../blockchain/registry";
import { formatEth } from "../utils/format";

interface DashboardProps {
  meters: MeterView[];
  bills: Bill[];
  loading: boolean;
  onRefresh: () => void;
}

export function Dashboard({ meters, bills, loading, onRefresh }: DashboardProps) {
  const pending = bills.filter((bill) => !bill.paid);
  const paid = bills.filter((bill) => bill.paid);
  const pendingTotal = pending.reduce((total, bill) => total + bill.amountWei, 0n);
  const paidTotal = paid.reduce((total, bill) => total + bill.amountWei, 0n);
  const activeMeters = meters.filter(({ meter }) => meter.active).length;

  const cards = [
    { label: "Medidores", value: meters.length },
    { label: "Ativos", value: activeMeters },
    { label: "Inativos", value: meters.length - activeMeters },
    { label: "Cobranças pendentes", value: pending.length },
    { label: "Cobranças pagas", value: paid.length },
    { label: "Total pendente", value: formatEth(pendingTotal) },
    { label: "Total pago", value: formatEth(paidTotal) }
  ];

  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Visão geral</p>
          <h1>Dashboard</h1>
        </div>
        <button className="button button-secondary" disabled={loading} onClick={onRefresh}>
          {loading ? "Atualizando…" : "Atualizar"}
        </button>
      </div>
      <div className="stats-grid">
        {cards.map((card) => (
          <article className="stat-card" key={card.label}>
            <span>{card.label}</span>
            <strong>{card.value}</strong>
          </article>
        ))}
      </div>
      <section className="panel">
        <div className="section-heading">
          <div>
            <p className="eyebrow">Blockchain local</p>
            <h2>Estado da operação</h2>
          </div>
        </div>
        <p className="muted">
          Valores consultados diretamente no EnergyRegistry da rede Anvil. O consumo e as
          cobranças permanecem on-chain.
        </p>
      </section>
    </>
  );
}
