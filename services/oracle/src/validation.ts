import { stringToHex } from "viem";
import type { ValidatedEnrollment, ValidatedReading } from "./types.js";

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

export function validateEnrollmentPayload(payload: unknown): ValidatedEnrollment {
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        throw new ValidationError("payload must be a JSON object");
    }

    const input = payload as Record<string, unknown>;
    if ("privateKey" in input) throw new ValidationError("privateKey is not accepted");
    for (const field of ["deviceId", "meterId", "publicKey", "enrollmentToken", "proof", "tlsCsr"]) {
        if (!(field in input)) throw new ValidationError(`missing field: ${field}`);
    }

    const deviceId = encodeDeviceId(input.deviceId);
    const meterId = parseUnsignedInteger(input.meterId, "meterId", { positive: true });
    if (typeof input.publicKey !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(input.publicKey)) {
        throw new ValidationError("publicKey must be 0x-prefixed 32-byte hex");
    }
    if (typeof input.enrollmentToken !== "string" || !/^[0-9a-fA-F]{64}$/.test(input.enrollmentToken)) {
        throw new ValidationError("enrollmentToken must be 32-byte hex");
    }
    if (typeof input.proof !== "string" || !/^0x[0-9a-fA-F]{128}$/.test(input.proof)) {
        throw new ValidationError("proof must be a 0x-prefixed 64-byte signature");
    }
    if (typeof input.tlsCsr !== "string"
        || input.tlsCsr.length > 8192
        || !input.tlsCsr.startsWith("-----BEGIN CERTIFICATE REQUEST-----")
        || !input.tlsCsr.includes("-----END CERTIFICATE REQUEST-----")
        || input.tlsCsr.includes("PRIVATE KEY")) {
        throw new ValidationError("tlsCsr must be a public PEM certificate signing request");
    }

    return {
        meterId,
        deviceId: deviceId.text,
        deviceIdBytes32: deviceId.bytes32,
        publicKey: input.publicKey as `0x${string}`,
        enrollmentToken: input.enrollmentToken,
        proof: input.proof,
        tlsCsr: input.tlsCsr,
    };
}

// The device identity comes from the mTLS certificate; the body only carries what the device declares about itself.
export function validateDeviceConfigPayload(payload: unknown): { runningFirmwareVersion: bigint } {
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        throw new ValidationError("payload must be a JSON object");
    }
    const input = payload as Record<string, unknown>;
    if (!("runningFirmwareVersion" in input)) throw new ValidationError("missing field: runningFirmwareVersion");
    return {
        runningFirmwareVersion: parseUnsignedInteger(input.runningFirmwareVersion, "runningFirmwareVersion", { positive: true }),
    };
}
