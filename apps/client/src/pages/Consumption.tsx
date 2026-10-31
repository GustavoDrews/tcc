import { useMemo, useState } from "react";
import { Activity } from "lucide-react";
import {
  BarChart,
  EmptyState,
  ExportButton,
  csvDecimal,
  Metric,
  PageHeader,
  Section,
  StepLineChart,
  formatDate,
  formatDay,
  formatKwh,
  plural,
  type CsvExport,
  type LinePoint
} from "@tcc/ui";
import type { CustomerMeterView } from "../blockchain/registry";
import {
  compareWithPrevious,
  monthLabel,
  monthOf,
  monthlyHistory,
  peakMonth,
  type MonthSummary
} from "../consumption/monthly";

// Geometria do gráfico apenas; os rótulos usam formatKwh (bigint exato).
const toKwhNumber = (wh: bigint) => Number(wh) / 1000;

function formatPermille(permille: bigint): string {
  const sign = permille > 0n ? "+" : permille < 0n ? "−" : "";
  const absolute = permille < 0n ? -permille : permille;
  return `${sign}${absolute / 10n},${absolute % 10n}%`;
}

export function monthNote(month: MonthSummary): string {
  if (month.consumptionWh === null) return "Sem leitura no mês";
  if (month.partial) return "Parcial: sem leitura antes do início do mês";
  return "";
}

export function Consumption({ meters, nowMs = Date.now() }: { meters: Pick<CustomerMeterView, "meter" | "readings">[]; nowMs?: number }) {
  const [selectedId, setSelectedId] = useState<string>(meters[0]?.meter.id.toString() ?? "");
  const selected = meters.find((view) => view.meter.id.toString() === selectedId) ?? meters[0];
  const currentKey = monthOf(BigInt(Math.floor(nowMs / 1000)));
  const history = useMemo(() => (selected ? monthlyHistory(selected.readings, currentKey) : []), [selected, currentKey.year, currentKey.month]);

  if (!selected) {
    return (
      <>
        <PageHeader title="Consumo" />
        <Section><EmptyState icon={<Activity size={20} />} title="Nenhum medidor associado a esta carteira">A distribuidora precisa associar um medidor à sua carteira.</EmptyState></Section>
      </>
    );
  }

  const current = history.at(-1);
  const comparison = current ? compareWithPrevious(history, current) : null;
  const lastReading = selected.readings.at(-1);
  const recent = history.slice(-12);
  const peak = peakMonth(recent);

  const points: LinePoint[] = [];
  if (current?.closing && current.baseline) {
    const base = current.baseline;
    const origin = current.partial ? base.timestamp : current.start;
    points.push({ key: "origin", x: Number(origin), y: 0, xLabel: current.partial ? `Primeira leitura (${formatDate(base.timestamp)})` : `Início do mês (referência: leitura de ${formatDate(base.timestamp)})`, display: formatKwh(0n) });
    for (const reading of current.readings) {
      if (current.partial && reading === base) continue;
      const delta = reading.energyWh - base.energyWh;
      points.push({ key: reading.sequence.toString(), x: Number(reading.timestamp), y: toKwhNumber(delta), xLabel: formatDate(reading.timestamp), display: formatKwh(delta) });
    }
  }

  return (
    <>
      <PageHeader
        actions={meters.length > 1 ? (
          <label className="meter-select">
            <span>Medidor</span>
            <select onChange={(event) => setSelectedId(event.target.value)} value={selected.meter.id.toString()}>
              {meters.map((view) => <option key={view.meter.id.toString()} value={view.meter.id.toString()}>Medidor #{view.meter.id.toString()}</option>)}
            </select>
          </label>
        ) : undefined}
        description="Quanto você consumiu em cada mês, calculado pela diferença entre as leituras do medidor."
        title="Consumo"
      />

      {selected.readings.length === 0 ? (
        <Section><EmptyState icon={<Activity size={20} />} title="Ainda não há leituras deste medidor">O consumo mensal aparece após as primeiras leituras do medidor.</EmptyState></Section>
      ) : (
        <>
          <Section title={`Este mês · ${current ? monthLabel(current.key, true) : ""}`}>
            <div className="month-summary">
              <Metric
                hint={current && current.consumptionWh !== null ? monthNote(current) || undefined : "Nenhuma leitura registrada neste mês até agora"}
                info="A última leitura do mês menos a última leitura antes dele. O medidor envia uma leitura por dia, então o consumo de hoje aparece após o próximo envio."
                label="Consumo acumulado no mês"
                size="hero"
                value={current && current.consumptionWh !== null ? formatKwh(current.consumptionWh) : "—"}
              />
              <div className="month-facts">
                <Metric
                  hint={comparison ? `${monthLabel(comparison.previous.key, true)}: ${formatKwh(comparison.previous.consumptionWh ?? 0n)}` : "Precisa de dois meses completos com leitura"}
                  info="Diferença em kWh e em porcentagem para o mês anterior. Só aparece quando os dois meses estão completos."
                  label="Comparação com o mês anterior"
                  tone={comparison && comparison.deltaWh > 0n ? "warning" : undefined}
                  value={comparison ? `${comparison.deltaWh >= 0n ? "+" : "−"}${formatKwh(comparison.deltaWh < 0n ? -comparison.deltaWh : comparison.deltaWh)}${comparison.deltaPermille !== null ? ` (${formatPermille(comparison.deltaPermille)})` : ""}` : "—"}
                />
                <Metric
                  hint={current?.baseline && current.closing ? `de ${formatDate(current.baseline.timestamp)} a ${formatDate(current.closing.timestamp)}` : undefined}
                  info="Quantas leituras entraram no cálculo deste mês, da leitura de referência até a mais recente."
                  label="Período considerado"
                  value={current?.closing ? plural(current.readings.length, "leitura", "leituras") : "—"}
                />
                <Metric label="Última leitura disponível" value={lastReading ? formatDate(lastReading.timestamp) : "—"} hint={lastReading ? `Contador: ${formatKwh(lastReading.energyWh)}` : undefined} />
              </div>
            </div>
            {points.length > 1 ? (
              <StepLineChart
                domain={{
                  start: Number(current!.start),
                  end: Number(current!.end),
                  startLabel: formatDay(current!.start),
                  endLabel: formatDay(current!.end - 1n)
                }}
                legend="Consumo acumulado no mês. A linha só sobe quando o medidor envia uma leitura, normalmente uma por dia."
                points={points}
                title={`Evolução do consumo em ${current ? monthLabel(current.key, true) : ""}`}
                unit="kWh"
              />
            ) : (
              <p className="ui-muted chart-empty">Ainda não há leituras suficientes neste mês para mostrar a evolução.</p>
            )}
          </Section>

          <Section
            actions={<ExportButton config={historyExport(peak?.id)} rows={history.slice().reverse()} />}
            info="Meses sem leitura aparecem como lacuna; o consumo desse intervalo entra no mês da leitura seguinte. “Parcial” indica o primeiro mês do medidor, sem leitura anterior para comparar."
            title="Histórico mensal"
          >
            <div className="history-layout">
              <div>
                <BarChart
                  data={recent.map((month) => ({
                    key: month.id,
                    label: monthLabel(month.key),
                    value: month.consumptionWh === null ? null : toKwhNumber(month.consumptionWh),
                    display: month.consumptionWh === null ? "" : formatKwh(month.consumptionWh),
                    note: monthNote(month) || (peak?.id === month.id ? "pico" : undefined)
                  }))}
                  highlightKey={peak?.id}
                  legend={peak?.consumptionWh != null ? `Pico: ${monthLabel(peak.key, true)} com ${formatKwh(peak.consumptionWh)}.` : undefined}
                  title="Consumo por mês"
                  unit="kWh"
                />
              </div>
              <div>
                <h3 className="subheading">Detalhe por mês</h3>
                <div className="ui-table-scroll">
                  <table className="ui-table ui-table-responsive history-table">
                    <caption className="ui-visually-hidden">Histórico mensal de consumo</caption>
                    <thead><tr><th>Mês</th><th className="ui-align-end">Consumo</th><th className="ui-col-low">Leitura inicial</th><th className="ui-col-low">Leitura final</th><th>Observação</th></tr></thead>
                    <tbody>
                      {history.slice().reverse().map((month) => (
                        <tr key={month.id}>
                          <td data-label="Mês">{monthLabel(month.key, true)}</td>
                          <td className="ui-align-end" data-label="Consumo">{month.consumptionWh === null ? "—" : formatKwh(month.consumptionWh)}</td>
                          <td className="ui-col-low" data-label="Leitura inicial">{month.baseline ? `${formatKwh(month.baseline.energyWh)} · ${formatDay(month.baseline.timestamp)}` : "—"}</td>
                          <td className="ui-col-low" data-label="Leitura final">{month.closing ? `${formatKwh(month.closing.energyWh)} · ${formatDay(month.closing.timestamp)}` : "—"}</td>
                          <td className="ui-muted" data-label="Observação">{monthNote(month) || (peak?.id === month.id ? "Pico do período" : "")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </Section>
        </>
      )}
    </>
  );
}

// Mesmas linhas e colunas da tabela "Detalhe por mês", geradas a partir do histórico já calculado.
function historyExport(peakId: string | undefined): CsvExport<MonthSummary> {
  return {
    fileName: "lumen-historico-consumo",
    columns: [
      { header: "Mês", value: (month) => monthLabel(month.key, true) },
      { header: "Consumo (kWh)", value: (month) => (month.consumptionWh === null ? null : csvDecimal(month.consumptionWh, 3)) },
      { header: "Leitura inicial (kWh)", value: (month) => (month.baseline ? csvDecimal(month.baseline.energyWh, 3) : null) },
      { header: "Data da leitura inicial", value: (month) => (month.baseline ? formatDay(month.baseline.timestamp) : "") },
      { header: "Leitura final (kWh)", value: (month) => (month.closing ? csvDecimal(month.closing.energyWh, 3) : null) },
      { header: "Data da leitura final", value: (month) => (month.closing ? formatDay(month.closing.timestamp) : "") },
      { header: "Observação", value: (month) => monthNote(month) || (peakId === month.id ? "Pico do período" : "") }
    ]
  };
}
