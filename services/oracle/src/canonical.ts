import { createHash } from "node:crypto";
import type { ValidatedReading } from "./types.js";

// Versão do texto canônico assinado; precisa coincidir com firmware/esp32/src/protocol.cpp.
export const protocolVersion = 1;

/**
 * Monta o texto canônico da leitura (um campo `nome=valor` por linha, separador `\n`).
 *
 * A ordem, os nomes e a representação decimal são o contrato com o firmware; qualquer mudança invalida
 * as assinaturas existentes. Especificação: `docs/protocol/esp32-oracle.md`.
 */
export function canonicalReading(reading: Pick<ValidatedReading, "meterId" | "deviceId" | "sequence" | "timestamp" | "voltageMv" | "currentMa" | "activePowerMw" | "energyWh" | "powerFactor" | "tamperDetected">): string {
    return [
        `version=${protocolVersion}`,
        `meterId=${reading.meterId}`,
        `deviceId=${reading.deviceId}`,
        `sequence=${reading.sequence}`,
        `timestamp=${reading.timestamp}`,
        `voltageMv=${reading.voltageMv}`,
        `currentMa=${reading.currentMa}`,
        `activePowerMw=${reading.activePowerMw}`,
        `energyWh=${reading.energyWh}`,
        `powerFactor=${reading.powerFactor}`,
        `tamperDetected=${reading.tamperDetected ? "true" : "false"}`,
    ].join("\n");
}

/** SHA-256 do texto canônico: é o digest que o ESP32 assina com Ed25519. */
export function canonicalDigest(reading: Parameters<typeof canonicalReading>[0]): Buffer {
    return createHash("sha256").update(Buffer.from(canonicalReading(reading), "utf8")).digest();
}
