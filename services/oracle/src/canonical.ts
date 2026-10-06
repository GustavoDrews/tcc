import { createHash } from "node:crypto";
import type { ValidatedReading } from "./types.js";

export const protocolVersion = 1;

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

export function canonicalDigest(reading: Parameters<typeof canonicalReading>[0]): Buffer {
    return createHash("sha256").update(Buffer.from(canonicalReading(reading), "utf8")).digest();
}
