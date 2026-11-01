import type { Leitura } from "@tcc/types/src/index";
import type { Hash, Hex } from "viem";

/** Evento LeituraRegistrada com a localização on-chain (bloco e transação) e o horário do bloco. */
export interface EventoLeituraChain {
  sequencia: bigint;
  timestamp: bigint;
  hashDados: Hex;
  violacaoDetectada: boolean;
  blockNumber: bigint;
  blockTimestamp: bigint;
  transactionHash: Hash;
  logIndex: number;
}

export interface LogLeituraChain {
  // Bloco mais recente no início da consulta: limite superior dos eventos e base das confirmações.
  ultimoBloco: bigint;
  eventos: EventoLeituraChain[];
}

export type EstadoRegistro = "encontrado" | "nao-encontrado" | "inconsistente";
export type Consumo = { tipo: "primeiro" } | { tipo: "ok"; wh: bigint } | { tipo: "diminuiu"; wh: bigint };

export interface RegistroLeitura {
  leitura: Leitura;
  status: EstadoRegistro;
  // Motivo legível quando status = inconsistente.
  pendencia?: string;
  // Evento correspondente; ausente em not-encontrado ou em duplicidade (nenhum é escolhido arbitrariamente).
  evento?: EventoLeituraChain;
  confirmacoes: bigint | null;
  consumo: Consumo;
}

export interface ResultadoRegistros {
  registros: RegistroLeitura[];
  // Eventos sem leitura correspondente no contrato: não deveria ocorrer, então é exibido como inconsistência.
  eventosOrfaos: EventoLeituraChain[];
}

/** Confirmações em contagem inclusiva (o próprio bloco conta 1); null se o bloco está além do último observado. */
export function confirmacoes(ultimoBloco: bigint, blockNumber: bigint): bigint | null {
  return blockNumber > ultimoBloco ? null : ultimoBloco - blockNumber + 1n;
}

function pendenciaEvento(leitura: Leitura, evento: EventoLeituraChain): string | undefined {
  if (evento.hashDados.toLowerCase() !== leitura.hashDados.toLowerCase()) return "Código do evento difere do gravado na leitura";
  if (evento.timestamp !== leitura.timestamp) return "Horário do evento difere do gravado na leitura";
  if (evento.violacaoDetectada !== leitura.violacaoDetectada) return "Indicador de violação do evento difere da leitura";
  return undefined;
}

/**
 * Associa leituras do contrato aos eventos LeituraRegistrada pela sequencia (nunca pela posição) e calcula o consumo entre leituras consecutivas do contador cumulativo (Wh, bigint).
 */
export function montarRegistros(leituras: readonly Leitura[], chain: LogLeituraChain): ResultadoRegistros {
  const ordenado = [...leituras].sort((a, b) => (a.sequencia < b.sequencia ? -1 : a.sequencia > b.sequencia ? 1 : 0));
  const eventosPorSequencia = new Map<bigint, EventoLeituraChain[]>();
  for (const evento of chain.eventos) eventosPorSequencia.set(evento.sequencia, [...(eventosPorSequencia.get(evento.sequencia) ?? []), evento]);
  const quantidadeLeituras = new Map<bigint, number>();
  for (const leitura of ordenado) quantidadeLeituras.set(leitura.sequencia, (quantidadeLeituras.get(leitura.sequencia) ?? 0) + 1);

  const registros = ordenado.map((leitura, indice): RegistroLeitura => {
    const anterior = ordenado[indice - 1];
    const consumo: Consumo = !anterior
      ? { tipo: "primeiro" }
      : leitura.energiaWh >= anterior.energiaWh
        ? { tipo: "ok", wh: leitura.energiaWh - anterior.energiaWh }
        : { tipo: "diminuiu", wh: anterior.energiaWh - leitura.energiaWh };
    const base = { leitura, consumo, confirmacoes: null };

    const corresponde = eventosPorSequencia.get(leitura.sequencia) ?? [];
    if ((quantidadeLeituras.get(leitura.sequencia) ?? 0) > 1) return { ...base, status: "inconsistente", pendencia: "Mais de uma leitura com a mesma sequência" };
    if (corresponde.length > 1) return { ...base, status: "inconsistente", pendencia: `${corresponde.length} eventos para a mesma sequência` };
    const [evento] = corresponde;
    if (!evento) return { ...base, status: "nao-encontrado" };
    const pendencia = pendenciaEvento(leitura, evento);
    return { ...base, evento, confirmacoes: confirmacoes(chain.ultimoBloco, evento.blockNumber), status: pendencia ? "inconsistente" : "encontrado", pendencia };
  });

  return { registros, eventosOrfaos: chain.eventos.filter((evento) => !quantidadeLeituras.has(evento.sequencia)) };
}
