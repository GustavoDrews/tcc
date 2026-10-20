import { createHash } from "node:crypto";
import { verifyEd25519Signature } from "./authentication.js";
import type { ValidatedEnrollment } from "./types.js";

/**
 * Texto canônico do enrollment (`tcc-enrollment-v2`), assinado pelo dispositivo como prova de posse da chave.
 * Inclui o SHA-256 do CSR, vinculando a chave Ed25519 ao pedido de certificado TLS.
 */
export function canonicalEnrollment(enrollment: Pick<ValidatedEnrollment, "meterId" | "deviceId" | "publicKey" | "enrollmentToken" | "tlsCsr">): string {
    const tlsCsrSha256 = createHash("sha256").update(enrollment.tlsCsr, "utf8").digest("hex");
    return [
        "tcc-enrollment-v2",
        `meterId=${enrollment.meterId}`,
        `deviceId=${enrollment.deviceId}`,
        `publicKey=${enrollment.publicKey.toLowerCase()}`,
        `enrollmentToken=${enrollment.enrollmentToken.toLowerCase()}`,
        `tlsCsrSha256=${tlsCsrSha256}`,
    ].join("\n");
}

/** @throws ValidationError se a prova Ed25519 do enrollment não conferir. */
export function verifyEnrollmentProof(enrollment: ValidatedEnrollment): void {
    const digest = createHash("sha256").update(canonicalEnrollment(enrollment), "utf8").digest();
    verifyEd25519Signature(enrollment.publicKey, digest, enrollment.proof, "invalid enrollment proof");
}
