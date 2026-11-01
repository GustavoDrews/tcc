import { FUSO_EXIBICAO } from "./formato";

// Meses civis no fuso fixo America/Sao_Paulo, independente do navegador (consumo mensal e mês de referência da cobrança).
const formatoPartes = new Intl.DateTimeFormat("en-US", {
  timeZone: FUSO_EXIBICAO,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23"
});

function partesNoFuso(epocaMs: number) {
  const partes = Object.fromEntries(formatoPartes.formatToParts(new Date(epocaMs)).map((parte) => [parte.type, parte.value]));
  return {
    year: Number(partes.year),
    month: Number(partes.month),
    day: Number(partes.day),
    hour: Number(partes.hour),
    minute: Number(partes.minute),
    second: Number(partes.second)
  };
}

export interface ChaveMes {
  ano: number;
  mes: number; // 1–12
}

/** Mês civil do timestamp no fuso America/Sao_Paulo. */
export function mesDe(timestamp: bigint): ChaveMes {
  const { year, month } = partesNoFuso(Number(timestamp) * 1000);
  return { ano: year, mes: month };
}

export function idMes({ ano, mes }: ChaveMes): string {
  return `${ano}-${String(mes).padStart(2, "0")}`;
}

export function somarMeses({ ano, mes }: ChaveMes, delta: number): ChaveMes {
  const indice = ano * 12 + (mes - 1) + delta;
  return { ano: Math.floor(indice / 12), mes: (indice % 12) + 1 };
}

// Instante (s) da meia-noite do dia 1 no fuso de referência; o offset é medido via Intl (cobre horário de verão histórico).
export function inicioMes({ ano, mes }: ChaveMes): bigint {
  const palpite = Date.UTC(ano, mes - 1, 1);
  let instante = palpite;
  for (let i = 0; i < 2; i += 1) {
    const local = partesNoFuso(instante);
    const comoUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
    instante = palpite - (comoUtc - instante);
  }
  return BigInt(Math.floor(instante / 1000));
}

const formatoReferencia = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_EXIBICAO, month: "2-digit", year: "numeric" });

// Mês de referência no formato de fatura ("09/2026"); para cobrança, o mês da leitura atual (fimPeriodo).
export function formatarMesReferencia(valor: bigint | ChaveMes): string {
  if (typeof valor === "bigint") return formatoReferencia.format(new Date(Number(valor) * 1000));
  return `${String(valor.mes).padStart(2, "0")}/${valor.ano}`;
}

// Nº de dias entre duas leituras, arredondado ao dia mais próximo (como na fatura).
export function diasEntre(comeco: bigint, fim: bigint): bigint {
  return fim > comeco ? (fim - comeco + 43_200n) / 86_400n : 0n;
}
