import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ValidatedEnrollment } from "./types.js";
import { ValidationError } from "./validation.js";

/**
 * Verifica a autoassinatura do CSR com `openssl req -verify` e exige exatamente um URI SAN
 * `urn:tcc:device:<deviceId>`. O certificado é emitido offline por `scripts/sign-client-csr.sh`.
 * @throws ValidationError se o CSR for inválido ou identificar outro dispositivo.
 */
export function verifyEnrollmentCsr(enrollment: ValidatedEnrollment): void {
    let details: string;
    try {
        details = execFileSync(
            "openssl",
            ["req", "-noout", "-verify", "-text"],
            { input: enrollment.tlsCsr, encoding: "utf8", maxBuffer: 16 * 1024 },
        );
    } catch {
        throw new ValidationError("tlsCsr signature or format is invalid");
    }

    const uriSans = [...details.matchAll(/URI:([^,\s]+)/g)].map((match) => match[1]);
    if (uriSans.length !== 1 || uriSans[0] !== `urn:tcc:device:${enrollment.deviceId}`) {
        throw new ValidationError("tlsCsr URI SAN must identify the enrolled device");
    }
}

/**
 * Grava o CSR em `<directory>/meter-<id>.csr` com permissão 0600, via arquivo temporário + rename atômico.
 * @returns Caminho do arquivo gravado.
 */
export function storeEnrollmentCsr(directory: string, enrollment: ValidatedEnrollment): string {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    const path = join(directory, `meter-${enrollment.meterId}.csr`);
    const temporaryPath = `${path}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
    writeFileSync(temporaryPath, enrollment.tlsCsr, { mode: 0o600, flag: "wx" });
    chmodSync(temporaryPath, 0o600);
    renameSync(temporaryPath, path);
    return path;
}
