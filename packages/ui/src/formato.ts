import { formatEther, hexToString } from "viem";

// Todos os horários exibidos usam o fuso civil brasileiro, igual ao agrupamento mensal do consumo.
export const FUSO_EXIBICAO = "America/Sao_Paulo";

const formatoDataHora = new Intl.DateTimeFormat("pt-BR", {
  timeZone: FUSO_EXIBICAO,
  dateStyle: "short",
  timeStyle: "short"
});
const formatoData = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_EXIBICAO, dateStyle: "short" });

export function formatarData(timestamp: bigint): string {
  return formatoDataHora.format(new Date(Number(timestamp) * 1000));
}

export function formatarDia(timestamp: bigint): string {
  return formatoData.format(new Date(Number(timestamp) * 1000));
}

export function formatarEndereco(endereco: string): string {
  return `${endereco.slice(0, 6)}…${endereco.slice(-4)}`;
}

export function formatarEth(valorWei: bigint): string {
  return `${formatEther(valorWei)} ETH`;
}

// Valores da demonstração ficam na casa de wei; abaixo de 10^12 wei (0,000001 ETH) exibe wei para não virar uma fila de zeros.
export function formatarValor(valorWei: bigint): string {
  return valorWei < 10n ** 12n ? formatarWei(valorWei) : formatarEth(valorWei);
}

export function formatarWei(valorWei: bigint): string {
  return `${valorWei.toLocaleString("pt-BR")} wei`;
}

export function formatarWh(energiaWh: bigint): string {
  return `${energiaWh.toLocaleString("pt-BR")} Wh`;
}

// Inteiro em mili-unidades → unidade com exatamente 3 casas (mV→V, mW→W, Wh→kWh), sem ponto flutuante.
export function formatarMili(valor: bigint, unidade: string): string {
  const negativo = valor < 0n;
  const maximo = negativo ? -valor : valor;
  const inteiro = (maximo / 1000n).toLocaleString("pt-BR");
  const fracao = (maximo % 1000n).toString().padStart(3, "0");
  return `${negativo ? "−" : ""}${inteiro},${fracao} ${unidade}`;
}

// A resolução do contador on-chain é 1 Wh: kWh com 3 casas, nada além disso.
export function formatarKwh(energiaWh: bigint): string {
  return formatarMili(energiaWh, "kWh");
}

export function formatarBytes32(valor: `0x${string}`): string {
  return valor.length > 18 ? `${valor.slice(0, 10)}…${valor.slice(-6)}` : valor;
}

// Identificadores são gravados como bytes32 UTF-8 preenchidos com zeros; o texto só é exibido se for legível.
export function bytes32ParaTexto(valor: `0x${string}`): string | null {
  try {
    const texto = hexToString(valor).replace(/\0+$/, "");
    return texto && !/[\0-\x1f\x7f]/.test(texto) ? texto : null;
  } catch {
    return null;
  }
}

/** "1 medidor" / "2 medidores": evita "medidor(es)" na tela. */
export function plural(quantidade: number | bigint, singular: string, formaPlural: string): string {
  return `${quantidade} ${quantidade === 1 || quantidade === 1n ? singular : formaPlural}`;
}
