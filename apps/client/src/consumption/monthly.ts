import type { EnergyReading } from "@tcc/types/src/index";
import { DISPLAY_TIME_ZONE } from "@tcc/ui";

// Regras do consumo mensal (fuso fixo America/Sao_Paulo, independente do navegador):
// - energyWh é um contador cumulativo: consumo do mês = contador de fechamento − contador base. Nunca soma leituras.
// - Fechamento: última leitura dentro do mês. Base: última leitura antes do início do mês.
// - Sem leitura anterior ao mês, a base é a primeira leitura do próprio mês e o mês é marcado como parcial.
// - Sem interpolação: o intervalo entre duas leituras que cruza a virada é atribuído inteiro ao mês da leitura de fechamento.
// - Mês sem nenhuma leitura fica sem valor (null), nunca 0; o consumo aparece no próximo mês que tiver leitura.

export const CONSUMPTION_TIME_ZONE = DISPLAY_TIME_ZONE;

const partsFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: CONSUMPTION_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23"
});

function zonedParts(epochMs: number) {
  const parts = Object.fromEntries(partsFormat.formatToParts(new Date(epochMs)).map((part) => [part.type, part.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second)
  };
}

export interface MonthKey {
  year: number;
  month: number; // 1–12
}

export function monthOf(timestamp: bigint): MonthKey {
  const { year, month } = zonedParts(Number(timestamp) * 1000);
  return { year, month };
}

export function monthId({ year, month }: MonthKey): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

export function addMonths({ year, month }: MonthKey, delta: number): MonthKey {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

// Instante (s) da meia-noite do dia 1 no fuso de referência; o offset é medido via Intl (cobre horário de verão histórico).
export function monthStart({ year, month }: MonthKey): bigint {
  const guess = Date.UTC(year, month - 1, 1);
  let instant = guess;
  for (let i = 0; i < 2; i += 1) {
    const local = zonedParts(instant);
    const asUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
    instant = guess - (asUtc - instant);
  }
  return BigInt(Math.floor(instant / 1000));
}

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
