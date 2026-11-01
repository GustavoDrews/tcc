import type { Leitura } from "@tcc/types/src/index";
import { FUSO_EXIBICAO, somarMeses, idMes, mesDe, inicioMes, type ChaveMes } from "@tcc/ui";

export { somarMeses, idMes, mesDe, inicioMes, type ChaveMes };

// Consumo do mês = contador da última leitura do mês − contador da última leitura antes dele (fuso de São Paulo).
// Sem interpolação: mês sem leitura fica null e o consumo cai no próximo mês com leitura; sem base, o mês é parcial.

export const FUSO_CONSUMO = FUSO_EXIBICAO;

export interface ResumoMes {
  chave: ChaveMes;
  id: string;
  comeco: bigint;
  fim: bigint;
  linhaBase: Leitura | null;
  fechando: Leitura | null;
  leituras: Leitura[];
  consumoWh: bigint | null;
  parcial: boolean;
}

export function resumirMes(leituras: readonly Leitura[], chave: ChaveMes): ResumoMes {
  const comeco = inicioMes(chave);
  const fim = inicioMes(somarMeses(chave, 1));
  const noMes = leituras.filter((leitura) => leitura.timestamp >= comeco && leitura.timestamp < fim);
  const antes = leituras.filter((leitura) => leitura.timestamp < comeco);
  const fechando = noMes.at(-1) ?? null;
  const referenciaAnterior = antes.at(-1) ?? null;
  const linhaBase = referenciaAnterior ?? noMes[0] ?? null;
  let consumoWh: bigint | null = null;
  if (fechando && linhaBase && fechando.energiaWh >= linhaBase.energiaWh) {
    consumoWh = fechando.energiaWh - linhaBase.energiaWh;
  }
  return {
    chave,
    id: idMes(chave),
    comeco,
    fim,
    linhaBase,
    fechando,
    leituras: noMes,
    consumoWh,
    parcial: fechando !== null && referenciaAnterior === null
  };
}

// Do mês da primeira leitura até `ate` (padrão: mês da última leitura), em ordem cronológica.
export function historicoMensal(leituras: readonly Leitura[], ate?: ChaveMes): ResumoMes[] {
  if (leituras.length === 0) return [];
  const ordenado = [...leituras].sort((a, b) => (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0));
  const primeiro = mesDe(ordenado[0].timestamp);
  const ultimo = ate ?? mesDe(ordenado[ordenado.length - 1].timestamp);
  const meses: ResumoMes[] = [];
  for (let chave = primeiro; idMes(chave) <= idMes(ultimo); chave = somarMeses(chave, 1)) {
    meses.push(resumirMes(ordenado, chave));
  }
  return meses;
}

export interface ComparacaoMes {
  anterior: ResumoMes;
  deltaWh: bigint;
  // Variação percentual em décimos de ponto (inteiro): evita ponto flutuante e falsa precisão.
  deltaPorMil: bigint | null;
}

// Só compara meses completos com valor; mês parcial ou sem leitura não é comparável.
export function compararComAnterior(historico: readonly ResumoMes[], atual: ResumoMes): ComparacaoMes | null {
  const anterior = historico.find((mes) => mes.id === idMes(somarMeses(atual.chave, -1)));
  if (!anterior || anterior.consumoWh === null || atual.consumoWh === null || anterior.parcial || atual.parcial) return null;
  const deltaWh = atual.consumoWh - anterior.consumoWh;
  return {
    anterior,
    deltaWh,
    deltaPorMil: anterior.consumoWh === 0n ? null : (deltaWh * 1000n) / anterior.consumoWh
  };
}

export function mesPico(historico: readonly ResumoMes[]): ResumoMes | null {
  return historico.reduce<ResumoMes | null>(
    (pico, mes) => mes.consumoWh !== null && (pico === null || mes.consumoWh > (pico.consumoWh ?? -1n)) ? mes : pico,
    null
  );
}

const formatoRotuloMes = new Intl.DateTimeFormat("pt-BR", { month: "short", year: "2-digit", timeZone: "UTC" });
const formatoMesLongo = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });

export function rotuloMes({ ano, mes }: ChaveMes, longo = false): string {
  const quando = new Date(Date.UTC(ano, mes - 1, 15));
  return (longo ? formatoMesLongo : formatoRotuloMes).format(quando).replace(".", "");
}
