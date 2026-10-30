import { formatEther, hexToString } from "viem";

// Todos os horários exibidos usam o fuso civil brasileiro, igual ao agrupamento mensal do consumo.
export const DISPLAY_TIME_ZONE = "America/Sao_Paulo";

const dateTimeFormat = new Intl.DateTimeFormat("pt-BR", {
  timeZone: DISPLAY_TIME_ZONE,
  dateStyle: "short",
  timeStyle: "short"
});
const dateFormat = new Intl.DateTimeFormat("pt-BR", { timeZone: DISPLAY_TIME_ZONE, dateStyle: "short" });

export function formatDate(timestamp: bigint): string {
  return dateTimeFormat.format(new Date(Number(timestamp) * 1000));
}

export function formatDay(timestamp: bigint): string {
  return dateFormat.format(new Date(Number(timestamp) * 1000));
}

export function formatAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function formatEth(amountWei: bigint): string {
  return `${formatEther(amountWei)} ETH`;
}

// Valores da demonstração ficam na casa de wei; abaixo de 10^12 wei (0,000001 ETH) exibe wei para não virar uma fila de zeros.
export function formatValue(amountWei: bigint): string {
  return amountWei < 10n ** 12n ? formatWei(amountWei) : formatEth(amountWei);
}

export function formatWei(amountWei: bigint): string {
  return `${amountWei.toLocaleString("pt-BR")} wei`;
}

export function formatWh(energyWh: bigint): string {
  return `${energyWh.toLocaleString("pt-BR")} Wh`;
}

// Inteiro em mili-unidades → unidade com exatamente 3 casas (mV→V, mW→W, Wh→kWh), sem ponto flutuante.
export function formatMilli(value: bigint, unit: string): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = (absolute / 1000n).toLocaleString("pt-BR");
  const fraction = (absolute % 1000n).toString().padStart(3, "0");
  return `${negative ? "−" : ""}${whole},${fraction} ${unit}`;
}

// A resolução do contador on-chain é 1 Wh: kWh com 3 casas, nada além disso.
export function formatKwh(energyWh: bigint): string {
  return formatMilli(energyWh, "kWh");
}

export function formatBytes32(value: `0x${string}`): string {
  return value.length > 18 ? `${value.slice(0, 10)}…${value.slice(-6)}` : value;
}

// Identificadores são gravados como bytes32 UTF-8 preenchidos com zeros; o texto só é exibido se for legível.
export function bytes32ToText(value: `0x${string}`): string | null {
  try {
    const text = hexToString(value).replace(/\0+$/, "");
    return text && !/[\0-\x1f\x7f]/.test(text) ? text : null;
  } catch {
    return null;
  }
}

/** "1 medidor" / "2 medidores": evita "medidor(es)" na tela. */
export function plural(count: number | bigint, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 || count === 1n ? singular : pluralForm}`;
}
