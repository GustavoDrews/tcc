import { stringToHex } from "viem";
import type { ValidatedEnrollment, ValidatedReading } from "./types.js";

/** Payload ou identidade inválidos; o handler HTTP responde 422 (rejeição definitiva). */
export class ValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ValidationError";
    }
}

// Campos obrigatórios de POST /readings; os nomes fazem parte do protocolo com o firmware (docs/protocol).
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

/**
 * Converte um inteiro não negativo recebido como número seguro ou texto decimal em `bigint`.
 * Texto é o formato preferido para valores que podem exceder `Number.MAX_SAFE_INTEGER`.
 */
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

/**
 * Formato aceito para `deviceId`: 1 a 32 caracteres ASCII (letras, dígitos, `.`, `_`, `-`), começando por letra ou
 * dígito. É o mesmo formato exigido no URI SAN `urn:tcc:device:<deviceId>` do certificado mTLS, então um dispositivo
 * aceito no enrollment sempre consegue se autenticar no listener de leituras.
 */
export const DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

/** Valida `deviceId` (`DEVICE_ID_PATTERN`) e o codifica como `bytes32`, igual ao registro on-chain. */
function encodeDeviceId(value: unknown): { text: string; bytes32: `0x${string}` } {
    if (typeof value !== "string" || value.length === 0 || value.length > 32) {
        throw new ValidationError("deviceId must contain 1 to 32 UTF-8 characters");
    }
    if (!DEVICE_ID_PATTERN.test(value)) {
        throw new ValidationError("deviceId must use only letters, digits, '.', '_' or '-', starting with a letter or digit");
    }

    const encoded = new TextEncoder().encode(value);
    if (encoded.length > 32) {
        throw new ValidationError("deviceId UTF-8 encoding must fit in 32 bytes");
    }

    return { text: value, bytes32: stringToHex(value, { size: 32 }) };
}

/**
 * Valida o corpo de `POST /readings` e normaliza os campos numéricos para `bigint`.
 *
 * Não verifica a assinatura nem o estado on-chain: isso é feito depois, sob o lock do dispositivo.
 * @throws ValidationError se algum campo estiver ausente, fora do formato ou do intervalo.
 */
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

/**
 * Valida o corpo de `POST /enrollment`.
 *
 * Rejeita explicitamente qualquer campo `privateKey` e CSRs que contenham material de chave privada.
 * @throws ValidationError se algum campo estiver ausente ou fora do formato.
 */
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

const ZERO_HASH = `0x${"00".repeat(32)}` as const;

/**
 * Valida o corpo de `POST /device-config`.
 *
 * A identidade do dispositivo vem do certificado mTLS; o corpo só traz o que o dispositivo declara sobre si.
 * `runningFirmwareSha256` (SHA-256 da imagem em execução, 64 hex) é opcional: firmwares anteriores não o enviam e
 * precisam continuar recebendo a configuração; ausente vira `bytes32(0)` ("não informado" no contrato).
 * @throws ValidationError se `runningFirmwareVersion` estiver ausente ou não for inteiro positivo, ou se
 *         `runningFirmwareSha256` vier em formato inválido.
 */
export function validateDeviceConfigPayload(payload: unknown): { runningFirmwareVersion: bigint; runningFirmwareSha256: `0x${string}` } {
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        throw new ValidationError("payload must be a JSON object");
    }
    const input = payload as Record<string, unknown>;
    if (!("runningFirmwareVersion" in input)) throw new ValidationError("missing field: runningFirmwareVersion");
    const sha256 = input.runningFirmwareSha256;
    if (sha256 !== undefined && (typeof sha256 !== "string" || !/^[0-9a-fA-F]{64}$/.test(sha256))) {
        throw new ValidationError("invalid field: runningFirmwareSha256");
    }
    return {
        runningFirmwareVersion: parseUnsignedInteger(input.runningFirmwareVersion, "runningFirmwareVersion", { positive: true }),
        runningFirmwareSha256: sha256 === undefined ? ZERO_HASH : `0x${sha256.toLowerCase()}`,
    };
}
