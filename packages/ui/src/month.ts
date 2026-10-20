import { DISPLAY_TIME_ZONE } from "./format";

// Meses civis no fuso fixo America/Sao_Paulo, independente do navegador (consumo mensal e mês de referência da cobrança).
const partsFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: DISPLAY_TIME_ZONE,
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

/** Mês civil do timestamp no fuso America/Sao_Paulo. */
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

const referenceFormat = new Intl.DateTimeFormat("pt-BR", { timeZone: DISPLAY_TIME_ZONE, month: "2-digit", year: "numeric" });

// Mês de referência no formato de fatura ("09/2026"); para cobrança, o mês da leitura atual (periodEnd).
export function formatReferenceMonth(value: bigint | MonthKey): string {
  if (typeof value === "bigint") return referenceFormat.format(new Date(Number(value) * 1000));
  return `${String(value.month).padStart(2, "0")}/${value.year}`;
}

// Nº de dias entre duas leituras, arredondado ao dia mais próximo (como na fatura).
export function daysBetween(start: bigint, end: bigint): bigint {
  return end > start ? (end - start + 43_200n) / 86_400n : 0n;
}
