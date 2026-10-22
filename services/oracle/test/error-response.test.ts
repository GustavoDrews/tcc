import { describe, expect, it } from "vitest";
import { BlockchainError } from "../src/blockchain.js";
import { EnrollmentError, publicErrorMessage } from "../src/server.js";
import { ValidationError } from "../src/validation.js";

// Texto típico do viem numa falha de RPC: carrega a URL do nó (e uma chave de API, se houver).
const viemDetail = "HTTP request failed.\n\nURL: https://rpc.example/v3/secret-api-key\nDetails: fetch failed";

describe("publicErrorMessage (B5)", () => {
    it("keeps the Oracle's own validation, enrollment and 4xx blockchain messages", () => {
        expect(publicErrorMessage(new ValidationError("missing field: sequence"), 422)).toBe("missing field: sequence");
        expect(publicErrorMessage(new EnrollmentError("meter is already provisioned", 409), 409)).toBe("meter is already provisioned");
        expect(publicErrorMessage(new BlockchainError("sequence conflict: x", 409), 409)).toBe("sequence conflict: x");
        expect(publicErrorMessage(new BlockchainError("EnergyRegistry rejected reading: TamperAlreadyDetected", 422), 422))
            .toBe("EnergyRegistry rejected reading: TamperAlreadyDetected");
        expect(publicErrorMessage(new BlockchainError("transaction confirmation timed out, retry the same reading: 0xab", 504), 504))
            .toContain("retry the same reading");
    });

    it("hides RPC and internal details on 5xx and unexpected errors", () => {
        const rpc = publicErrorMessage(new BlockchainError(`Unable to read meter 1: ${viemDetail}`, 502), 502);
        const config = publicErrorMessage(new BlockchainError("EnergyRegistry has no bytecode at configured address", 500), 500);
        const unexpected = publicErrorMessage(new Error("EACCES: permission denied, open '/repo/data/enrollment-tokens.json'"), 400);
        expect(rpc).toBe("blockchain unavailable, retry later");
        expect(config).toBe("internal Oracle error");
        expect(unexpected).toBe("unexpected request error");
        expect(publicErrorMessage("not an Error", 400)).toBe("unexpected request error");
        for (const message of [rpc, config, unexpected]) expect(message).not.toMatch(/rpc\.example|secret|\/repo/);
    });
});
