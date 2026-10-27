import type { EnergyReading } from "@tcc/types/src/index";
import { encodeAbiParameters, keccak256, parseAbiParameters, type Hash, type Hex } from "viem";

// Mesma ordem e tipos de EnergyRegistry.computeDataHash: abi.encode preenche o uint16 até 32 bytes, como o viem.
const dataHashParameters = parseAbiParameters("uint256, uint256, uint256, uint256, uint256, uint256, uint16, uint256, bool");

/** Evento ReadingRecorded com a localização on-chain (bloco e transação) e o horário do bloco. */
export interface ChainReadingEvent {
  sequence: bigint;
  timestamp: bigint;
  dataHash: Hex;
  tamperDetected: boolean;
  blockNumber: bigint;
  blockTimestamp: bigint;
  transactionHash: Hash;
  logIndex: number;
}

export interface ChainReadingLog {
  // Bloco mais recente no início da consulta: limite superior dos eventos e base das confirmações.
  latestBlock: bigint;
  events: ChainReadingEvent[];
}

export type RecordStatus = "found" | "not-found" | "inconsistent";
export type HashStatus = "valid" | "divergent" | "unavailable";
export type Consumption = { kind: "first" } | { kind: "ok"; wh: bigint } | { kind: "decreased"; wh: bigint };

export interface ReadingRecord {
  reading: EnergyReading;
  status: RecordStatus;
  // Motivo legível quando status = inconsistent.
  issue?: string;
  // Evento correspondente; ausente em not-found ou em duplicidade (nenhum é escolhido arbitrariamente).
  event?: ChainReadingEvent;
  confirmations: bigint | null;
  hash: HashStatus;
  consumption: Consumption;
}

export interface RecordsResult {
  records: ReadingRecord[];
  // Eventos sem leitura correspondente no contrato: não deveria ocorrer, então é exibido como inconsistência.
  orphanEvents: ChainReadingEvent[];
}

/** Recalcula o dataHash como EnergyRegistry.computeDataHash; null se faltar algum campo ou o cálculo falhar. */
export function computeReadingHash(meterId: bigint, reading: EnergyReading): Hex | null {
  const { timestamp, voltageMv, currentMa, activePowerMw, energyWh, powerFactor, sequence, tamperDetected } = reading;
  const integers = [meterId, timestamp, voltageMv, currentMa, activePowerMw, energyWh, sequence];
  if (integers.some((value) => typeof value !== "bigint") || !Number.isInteger(powerFactor) || typeof tamperDetected !== "boolean") return null;
  try {
    return keccak256(encodeAbiParameters(dataHashParameters, [meterId, timestamp, voltageMv, currentMa, activePowerMw, energyWh, powerFactor, sequence, tamperDetected]));
  } catch {
    return null;
  }
}

/** Confirmações em contagem inclusiva (o próprio bloco conta 1); null se o bloco está além do último observado. */
export function confirmations(latestBlock: bigint, blockNumber: bigint): bigint | null {
  return blockNumber > latestBlock ? null : latestBlock - blockNumber + 1n;
}

function eventIssue(reading: EnergyReading, event: ChainReadingEvent): string | undefined {
  if (event.dataHash.toLowerCase() !== reading.dataHash.toLowerCase()) return "Código do evento difere do gravado na leitura";
  if (event.timestamp !== reading.timestamp) return "Horário do evento difere do gravado na leitura";
  if (event.tamperDetected !== reading.tamperDetected) return "Indicador de violação do evento difere da leitura";
  return undefined;
}

/**
 * Associa leituras do contrato aos eventos ReadingRecorded pela sequence (nunca pela posição), confere o hash
 * e calcula o consumo entre leituras consecutivas do contador cumulativo (Wh, bigint).
 */
export function buildRecords(meterId: bigint, readings: readonly EnergyReading[], chain: ChainReadingLog): RecordsResult {
  const sorted = [...readings].sort((a, b) => (a.sequence < b.sequence ? -1 : a.sequence > b.sequence ? 1 : 0));
  const eventsBySequence = new Map<bigint, ChainReadingEvent[]>();
  for (const event of chain.events) eventsBySequence.set(event.sequence, [...(eventsBySequence.get(event.sequence) ?? []), event]);
  const readingCount = new Map<bigint, number>();
  for (const reading of sorted) readingCount.set(reading.sequence, (readingCount.get(reading.sequence) ?? 0) + 1);

  const records = sorted.map((reading, index): ReadingRecord => {
    const recomputed = computeReadingHash(meterId, reading);
    const hash: HashStatus = recomputed === null ? "unavailable" : recomputed.toLowerCase() === reading.dataHash.toLowerCase() ? "valid" : "divergent";
    const previous = sorted[index - 1];
    const consumption: Consumption = !previous
      ? { kind: "first" }
      : reading.energyWh >= previous.energyWh
        ? { kind: "ok", wh: reading.energyWh - previous.energyWh }
        : { kind: "decreased", wh: previous.energyWh - reading.energyWh };
    const base = { reading, hash, consumption, confirmations: null };

    const matches = eventsBySequence.get(reading.sequence) ?? [];
    if ((readingCount.get(reading.sequence) ?? 0) > 1) return { ...base, status: "inconsistent", issue: "Mais de uma leitura com a mesma sequência" };
    if (matches.length > 1) return { ...base, status: "inconsistent", issue: `${matches.length} eventos para a mesma sequência` };
    const [event] = matches;
    if (!event) return { ...base, status: "not-found" };
    const issue = eventIssue(reading, event);
    return { ...base, event, confirmations: confirmations(chain.latestBlock, event.blockNumber), status: issue ? "inconsistent" : "found", issue };
  });

  return { records, orphanEvents: chain.events.filter((event) => !readingCount.has(event.sequence)) };
}
