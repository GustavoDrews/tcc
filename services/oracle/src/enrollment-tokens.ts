import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Só o SHA-256 do token é persistido; o token em claro é exibido uma única vez pela CLI.
interface StoredEnrollmentToken {
    tokenHash: string;
    meterId: string;
    expiresAt: number;
}

export interface EnrollmentToken {
    meterId: bigint;
    expiresAt: number;
}

/**
 * Armazena tokens de enrollment de uso único em um arquivo JSON (permissão 0600).
 *
 * Cada operação relê o arquivo, então a CLI e o servidor enxergam o mesmo estado; escritas concorrentes dos
 * dois processos não são coordenadas (a última vence).
 */
export class EnrollmentTokenStore {
    constructor(private readonly path: string) {
        this.load();
    }

/** Cria um token para o medidor, substituindo o anterior dele e descartando os expirados. */
    create(meterId: bigint, ttlSeconds: number, now = Date.now()): string {
        if (meterId <= 0n) throw new Error("meterId must be positive");
        if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1) {
            throw new Error("token TTL must be a positive integer");
        }

        const token = randomBytes(32).toString("hex");
        const nowSeconds = Math.floor(now / 1000);
        const expiresAt = nowSeconds + ttlSeconds;
        if (!Number.isSafeInteger(expiresAt)) throw new Error("token expiry is out of range");
        const records = this.load().filter((record) => record.meterId !== meterId.toString() && record.expiresAt > nowSeconds);
        records.push({
            tokenHash: hashToken(token),
            meterId: meterId.toString(),
            expiresAt,
        });
        this.persist(records);
        return token;
    }

/** Procura um token válido (comparação em tempo constante); `undefined` se não existir ou estiver expirado. */
    find(token: string, now = Date.now()): EnrollmentToken | undefined {
        const tokenHash = Buffer.from(hashToken(token), "hex");
        const nowSeconds = Math.floor(now / 1000);
        const record = this.load().find((candidate) => {
            const storedHash = Buffer.from(candidate.tokenHash, "hex");
            return storedHash.length === tokenHash.length && timingSafeEqual(storedHash, tokenHash);
        });
        if (!record || record.expiresAt <= nowSeconds) return undefined;
        return { meterId: BigInt(record.meterId), expiresAt: record.expiresAt };
    }

/** Remove o token após um enrollment bem-sucedido. */
    consume(token: string): void {
        const tokenHash = Buffer.from(hashToken(token), "hex");
        const records = this.load().filter((record) => {
            const storedHash = Buffer.from(record.tokenHash, "hex");
            return storedHash.length !== tokenHash.length || !timingSafeEqual(storedHash, tokenHash);
        });
        this.persist(records);
    }

    private load(): StoredEnrollmentToken[] {
        if (!existsSync(this.path)) return [];
        const value: unknown = JSON.parse(readFileSync(this.path, "utf8"));
        if (!Array.isArray(value)) throw new Error("Enrollment token store must be a JSON array");
        for (const record of value) {
            if (record === null || typeof record !== "object"
                || typeof record.tokenHash !== "string" || !/^[0-9a-f]{64}$/.test(record.tokenHash)
                || typeof record.meterId !== "string" || !/^\d+$/.test(record.meterId)
                || !Number.isSafeInteger(record.expiresAt)) {
                throw new Error("Enrollment token store contains an invalid record");
            }
        }
        return value as StoredEnrollmentToken[];
    }

    private persist(records: StoredEnrollmentToken[]): void {
        const directory = dirname(this.path);
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        chmodSync(directory, 0o700);
        const temporaryPath = `${this.path}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
        writeFileSync(temporaryPath, `${JSON.stringify(records, null, 2)}\n`, { mode: 0o600, flag: "wx" });
        chmodSync(temporaryPath, 0o600);
        renameSync(temporaryPath, this.path);
    }
}

function hashToken(token: string): string {
    return createHash("sha256").update(token, "utf8").digest("hex");
}
