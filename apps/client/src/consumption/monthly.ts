import type { EnergyReading } from "@tcc/types/src/index";
import { DISPLAY_TIME_ZONE, addMonths, monthId, monthOf, monthStart, type MonthKey } from "@tcc/ui";

export { addMonths, monthId, monthOf, monthStart, type MonthKey };

// Regras do consumo mensal (fuso fixo America/Sao_Paulo, independente do navegador):
// - energyWh é um contador cumulativo: consumo do mês = contador de fechamento − contador base. Nunca soma leituras.
// - Fechamento: última leitura dentro do mês. Base: última leitura antes do início do mês.
// - Sem leitura anterior ao mês, a base é a primeira leitura do próprio mês e o mês é marcado como parcial.
// - Sem interpolação: o intervalo entre duas leituras que cruza a virada é atribuído inteiro ao mês da leitura de fechamento.
// - Mês sem nenhuma leitura fica sem valor (null), nunca 0; o consumo aparece no próximo mês que tiver leitura.

export const CONSUMPTION_TIME_ZONE = DISPLAY_TIME_ZONE;

export interface MonthSummary {
  key: MonthKey;
  id: string;
  start: bigint;
  end: bigint;
  baseline: EnergyReading | null;
  closing: EnergyReading | null;
  readings: EnergyReading[];
  consumptionWh: bigint | null;
  partial: boolean;
}

export function summarizeMonth(readings: readonly EnergyReading[], key: MonthKey): MonthSummary {
  const start = monthStart(key);
  const end = monthStart(addMonths(key, 1));
  const inMonth = readings.filter((reading) => reading.timestamp >= start && reading.timestamp < end);
  const before = readings.filter((reading) => reading.timestamp < start);
  const closing = inMonth.at(-1) ?? null;
  const priorBaseline = before.at(-1) ?? null;
  const baseline = priorBaseline ?? inMonth[0] ?? null;
  let consumptionWh: bigint | null = null;
  if (closing && baseline && closing.energyWh >= baseline.energyWh) {
    consumptionWh = closing.energyWh - baseline.energyWh;
  }
  return {
    key,
    id: monthId(key),
    start,
    end,
    baseline,
    closing,
    readings: inMonth,
    consumptionWh,
    partial: closing !== null && priorBaseline === null
  };
}

// Do mês da primeira leitura até `until` (padrão: mês da última leitura), em ordem cronológica.
export function monthlyHistory(readings: readonly EnergyReading[], until?: MonthKey): MonthSummary[] {
  if (readings.length === 0) return [];
  const sorted = [...readings].sort((a, b) => (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0));
  const first = monthOf(sorted[0].timestamp);
  const last = until ?? monthOf(sorted[sorted.length - 1].timestamp);
  const months: MonthSummary[] = [];
  for (let key = first; monthId(key) <= monthId(last); key = addMonths(key, 1)) {
    months.push(summarizeMonth(sorted, key));
  }
  return months;
}

export interface MonthComparison {
  previous: MonthSummary;
  deltaWh: bigint;
  // Variação percentual em décimos de ponto (inteiro): evita ponto flutuante e falsa precisão.
  deltaPermille: bigint | null;
}

// Só compara meses completos com valor; mês parcial ou sem leitura não é comparável.
export function compareWithPrevious(history: readonly MonthSummary[], current: MonthSummary): MonthComparison | null {
  const previous = history.find((month) => month.id === monthId(addMonths(current.key, -1)));
  if (!previous || previous.consumptionWh === null || current.consumptionWh === null || previous.partial || current.partial) return null;
  const deltaWh = current.consumptionWh - previous.consumptionWh;
  return {
    previous,
    deltaWh,
    deltaPermille: previous.consumptionWh === 0n ? null : (deltaWh * 1000n) / previous.consumptionWh
  };
}

export function peakMonth(history: readonly MonthSummary[]): MonthSummary | null {
  return history.reduce<MonthSummary | null>(
    (peak, month) => month.consumptionWh !== null && (peak === null || month.consumptionWh > (peak.consumptionWh ?? -1n)) ? month : peak,
    null
  );
}

const monthLabelFormat = new Intl.DateTimeFormat("pt-BR", { month: "short", year: "2-digit", timeZone: "UTC" });
const monthLongFormat = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });

export function monthLabel({ year, month }: MonthKey, long = false): string {
  const date = new Date(Date.UTC(year, month - 1, 15));
  return (long ? monthLongFormat : monthLabelFormat).format(date).replace(".", "");
}
