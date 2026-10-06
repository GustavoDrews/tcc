import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EnrollmentTokenStore } from "../src/enrollment-tokens.js";

let directory: string;

afterEach(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
});

describe("enrollment token store", () => {
    it("creates a random token and persists only its hash with expiry", () => {
        directory = mkdtempSync(join(tmpdir(), "oracle-enrollment-"));
        const path = join(directory, "tokens.json");
        const store = new EnrollmentTokenStore(path);
        const token = store.create(1n, 60, 1_000_000);
        const persisted = readFileSync(path, "utf8");

        expect(token).toMatch(/^[0-9a-f]{64}$/);
        expect(persisted).not.toContain(token);
        expect(persisted).toContain('"meterId": "1"');
        expect(store.find(token, 1_000_000)).toEqual({ meterId: 1n, expiresAt: 1060 });
    });

    it("rejects invalid, expired, and consumed tokens, including after reload", () => {
        directory = mkdtempSync(join(tmpdir(), "oracle-enrollment-"));
        const path = join(directory, "tokens.json");
        const store = new EnrollmentTokenStore(path);
        const expired = store.create(1n, 1, 1_000_000);
        expect(store.find("invalid", 1_000_000)).toBeUndefined();
        expect(store.find(expired, 1_001_000)).toBeUndefined();

        const valid = store.create(1n, 60, 1_000_000);
        expect(new EnrollmentTokenStore(path).find(valid, 1_000_000)?.meterId).toBe(1n);
        store.consume(valid);
        expect(new EnrollmentTokenStore(path).find(valid, 1_000_000)).toBeUndefined();
    });

    it("replaces earlier active token for same meter", () => {
        directory = mkdtempSync(join(tmpdir(), "oracle-enrollment-"));
        const store = new EnrollmentTokenStore(join(directory, "tokens.json"));
        const first = store.create(1n, 60);
        const second = store.create(1n, 60);

        expect(store.find(first)).toBeUndefined();
        expect(store.find(second)?.meterId).toBe(1n);
    });
});
