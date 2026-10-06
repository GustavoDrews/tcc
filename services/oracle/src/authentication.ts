import { createPublicKey, verify } from "node:crypto";
import { canonicalDigest } from "./canonical.js";
import type { DeviceRegistration, ValidatedReading } from "./types.js";
import { ValidationError } from "./validation.js";

const ed25519SpkiPrefix = Buffer.from("302a300506032b6570032100", "hex");

function decodeHex(value: string, field: string, expectedBytes: number): Buffer {
    if (!/^0x[0-9a-fA-F]+$/.test(value) || value.length !== 2 + expectedBytes * 2) {
        throw new ValidationError(`${field} must be 0x-prefixed ${expectedBytes}-byte hex`);
    }
    return Buffer.from(value.slice(2), "hex");
}

function publicKeyObject(publicKey: string): ReturnType<typeof createPublicKey> {
    const raw = decodeHex(publicKey, "publicKey", 32);
    return createPublicKey({
        key: Buffer.concat([ed25519SpkiPrefix, raw]),
        format: "der",
        type: "spki",
    });
}

export function verifyDeviceSignature(
    reading: ValidatedReading,
    registration: DeviceRegistration,
): void {
    if (registration.meterId !== reading.meterId) {
        throw new ValidationError("deviceId does not match registered meterId");
    }

    const signature = decodeHex(reading.signature, "signature", 64);
    const valid = verify(null, canonicalDigest(reading), publicKeyObject(registration.publicKey), signature);
    if (!valid) throw new ValidationError("invalid device signature");
}
