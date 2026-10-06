import { createHash } from "node:crypto";
import { verifyEd25519Signature } from "./authentication.js";
import type { ValidatedEnrollment } from "./types.js";

export function canonicalEnrollment(enrollment: Pick<ValidatedEnrollment, "meterId" | "deviceId" | "publicKey" | "enrollmentToken">): string {
    return [
        "tcc-enrollment-v1",
        `meterId=${enrollment.meterId}`,
        `deviceId=${enrollment.deviceId}`,
        `publicKey=${enrollment.publicKey.toLowerCase()}`,
        `enrollmentToken=${enrollment.enrollmentToken.toLowerCase()}`,
    ].join("\n");
}

export function verifyEnrollmentProof(enrollment: ValidatedEnrollment): void {
    const digest = createHash("sha256").update(canonicalEnrollment(enrollment), "utf8").digest();
    verifyEd25519Signature(enrollment.publicKey, digest, enrollment.proof, "invalid enrollment proof");
}
