import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalEnrollment, verifyEnrollmentProof } from "../src/enrollment.js";
import { validateEnrollmentPayload, ValidationError } from "../src/validation.js";

const keys = generateKeyPairSync("ed25519");
const publicKeyDer = keys.publicKey.export({ format: "der", type: "spki" });
const publicKey = `0x${publicKeyDer.subarray(-32).toString("hex")}`;

function payload() {
    return {
        meterId: 1,
        deviceId: "ESP32-001",
        publicKey,
        enrollmentToken: "ab".repeat(32),
        tlsCsr: "-----BEGIN CERTIFICATE REQUEST-----\npublic csr bytes\n-----END CERTIFICATE REQUEST-----",
    };
}

function signedPayload() {
    const input = payload();
    const enrollment = validateEnrollmentPayload({ ...input, proof: `0x${"00".repeat(64)}` });
    const digest = createHash("sha256").update(canonicalEnrollment(enrollment), "utf8").digest();
    const proof = sign(null, digest, keys.privateKey).toString("hex");
    return { ...input, proof: `0x${proof}` };
}

describe("enrollment payload", () => {
    it("validates payload and verifies proof over domain-separated enrollment", () => {
        const validated = validateEnrollmentPayload(signedPayload());
        expect(canonicalEnrollment(validated)).toContain("tcc-enrollment-v2");
        expect(() => verifyEnrollmentProof(validated)).not.toThrow();
    });

    it("binds the CSR digest into the Ed25519 enrollment proof", () => {
        const validated = validateEnrollmentPayload(signedPayload());
        expect(() => verifyEnrollmentProof({
            ...validated,
            tlsCsr: `${validated.tlsCsr}\nchanged`,
        })).toThrow("invalid enrollment proof");
    });

    it("rejects private keys, malformed keys and invalid proof", () => {
        expect(() => validateEnrollmentPayload({ ...payload(), privateKey: "secret", proof: `0x${"00".repeat(64)}` })).toThrow("privateKey");
        expect(() => validateEnrollmentPayload({ ...payload(), publicKey: "0x1234", proof: `0x${"00".repeat(64)}` })).toThrow("publicKey");
        expect(() => validateEnrollmentPayload({ ...payload(), tlsCsr: "-----BEGIN PRIVATE KEY-----", proof: `0x${"00".repeat(64)}` })).toThrow("tlsCsr");
        const invalid = validateEnrollmentPayload({ ...payload(), proof: `0x${"00".repeat(64)}` });
        expect(() => verifyEnrollmentProof(invalid)).toThrow(ValidationError);
    });
});
