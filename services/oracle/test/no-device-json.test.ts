import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function sourceFiles(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const path = join(directory, entry.name);
        return entry.isDirectory() ? sourceFiles(path) : [path];
    });
}

describe("production identity source", () => {
    it("does not load a local device registry", () => {
        const sourceDirectory = new URL("../src/", import.meta.url);
        const files = sourceFiles(sourceDirectory.pathname);
        const matches = files.filter((path) => /devices\.json|ORACLE_DEVICE_REGISTRY_PATH|loadDeviceRegistry/.test(readFileSync(path, "utf8")));
        expect(matches).toEqual([]);
    });
});