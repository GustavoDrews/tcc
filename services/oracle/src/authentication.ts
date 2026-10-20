import { createPublicKey, verify } from "node:crypto";
import { canonicalDigest } from "./canonical.js";
import type { ValidatedReading } from "./types.js";
import { ValidationError } from "./validation.js";

// Prefixo DER SubjectPublicKeyInfo de Ed25519: permite importar a chave crua de 32 bytes no node:crypto.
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

/**
 * Verifica uma assinatura Ed25519 sobre `message` com a chave pública crua do dispositivo.
 * @param errorMessage Mensagem do `ValidationError` lançado se a assinatura não conferir (asserida pelos testes).
 * @throws ValidationError se chave ou assinatura estiverem malformadas ou se a assinatura for inválida.
 */
export function verifyEd25519Signature(publicKey: string, message: Uint8Array, signatureHex: string, errorMessage: string): void {
    const signature = decodeHex(signatureHex, "signature", 64);
    const valid = verify(null, message, publicKeyObject(publicKey), signature);
    if (!valid) throw new ValidationError(errorMessage);
}

/** Verifica a assinatura do dispositivo sobre o SHA-256 do texto canônico da leitura. */
export function verifyDeviceSignature(reading: ValidatedReading, publicKey: string): void {
    verifyEd25519Signature(publicKey, canonicalDigest(reading), reading.signature, "invalid device signature");
}
