import { stringToHex } from "viem";
import type { ValidatedReading } from "./types.js";

export class ValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ValidationError";
    }
}

const requiredFields = [
    "meterId",
    "deviceId",
    "sequence",
    "timestamp",
    "voltageMv",
    "currentMa",
    "activePowerMw",
    "energyWh",
    "powerFactor",
    "tamperDetected",
    "signature",
] as const;

function parseUnsignedInteger(value: unknown, field: string, options: { positive?: boolean } = {}): bigint {
    if (typeof value === "number") {
        if (!Number.isSafeInteger(value) || value < 0) {
            throw new ValidationError(`${field} must be a safe integer`);
        }
        value = String(value);
    }
    if (typeof value !== "string" || !/^\d+$/.test(value)) {
        throw new ValidationError(`${field} must be a non-negative decimal integer`);
    }

    const parsed = BigInt(value);
    if (options.positive && parsed === 0n) {
        throw new ValidationError(`${field} must be greater than zero`);
    }
    return parsed;
}

function encodeDeviceId(value: unknown): { text: string; bytes32: `0x${string}` } {
    if (typeof value !== "string" || value.length === 0 || value.length > 32) {
        throw new ValidationError("deviceId must contain 1 to 32 UTF-8 characters");
    }

    const encoded = new TextEncoder().encode(value);
    if (encoded.length > 32) {
        throw new ValidationError("deviceId UTF-8 encoding must fit in 32 bytes");
    }

    return { text: value, bytes32: stringToHex(value, { size: 32 }) };
}

export function validateReadingPayload(payload: unknown): ValidatedReading {
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        throw new ValidationError("payload must be a JSON object");
    }

    const input = payload as Record<string, unknown>;
    for (const field of requiredFields) {
        if (!(field in input)) {
            throw new ValidationError(`missing field: ${field}`);
        }
    }

    const deviceId = encodeDeviceId(input.deviceId);
    if (typeof input.powerFactor !== "number" || !Number.isInteger(input.powerFactor) || input.powerFactor < 0 || input.powerFactor > 1000) {
        throw new ValidationError("powerFactor must be an integer from 0 to 1000");
    }
    if (typeof input.tamperDetected !== "boolean") {
        throw new ValidationError("tamperDetected must be boolean");
    }
    if (typeof input.signature !== "string") {
        throw new ValidationError("signature must be a hex string");
    }

    return {
        meterId: parseUnsignedInteger(input.meterId, "meterId", { positive: true }),
        deviceId: deviceId.text,
        deviceIdBytes32: deviceId.bytes32,
        sequence: parseUnsignedInteger(input.sequence, "sequence", { positive: true }),
        timestamp: parseUnsignedInteger(input.timestamp, "timestamp", { positive: true }),
        voltageMv: parseUnsignedInteger(input.voltageMv, "voltageMv"),
        currentMa: parseUnsignedInteger(input.currentMa, "currentMa"),
        activePowerMw: parseUnsignedInteger(input.activePowerMw, "activePowerMw"),
        energyWh: parseUnsignedInteger(input.energyWh, "energyWh"),
        powerFactor: input.powerFactor,
        tamperDetected: input.tamperDetected,
        signature: input.signature as string,
    };
}
