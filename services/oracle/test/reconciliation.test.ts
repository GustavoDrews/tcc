import energyRegistryAbiJson from "@tcc/abi/EnergyRegistry.json" with { type: "json" };
import {
    ContractFunctionExecutionError,
    ContractFunctionRevertedError,
    encodeErrorResult,
    stringToHex,
    TransactionNotFoundError,
    WaitForTransactionReceiptTimeoutError,
    type Abi,
    type Hash,
    type Hex,
} from "viem";
import { describe, expect, it } from "vitest";
import {
    BlockchainError,
    computeReadingHash,
    getDeviceIdentity,
    getDeviceIdentityByDeviceId,
    recordReading,
    type Blockchain,
} from "../src/blockchain.js";
import type { ValidatedReading } from "../src/types.js";

const abi = energyRegistryAbiJson as Abi;
let registryCounter = 0;

interface FakeState {
    meter: {
        id: bigint;
        deviceId: Hex;
        publicKey: Hex;
        active: boolean;
        firmwareVersion: bigint;
        tamperDetected: boolean;
        lastSequence: bigint;
        lastTimestamp: bigint;
        lastEnergyWh: bigint;
    };
    latest: { sequence: bigint; dataHash: Hex } | null;
    knownTransactions: Set<Hash>;
    receipt: (hash: Hash) => Promise<{ status: "success" | "reverted" }>;
    simulateError?: unknown;
    // Falha injetada nas leituras de identidade (getMeter / meterForDeviceId).
    readError?: unknown;
    meterForDeviceId?: bigint;
}

function reading(overrides: Partial<ValidatedReading> = {}): ValidatedReading {
    return {
        meterId: 1n,
        deviceId: "ESP-001",
        deviceIdBytes32: stringToHex("ESP-001", { size: 32 }),
        sequence: 5n,
        timestamp: 1_700_086_400n,
        voltageMv: 220000n,
        currentMa: 1000n,
        activePowerMw: 220000000n,
        energyWh: 5280n,
        powerFactor: 1000,
        tamperDetected: false,
        signature: `0x${"11".repeat(64)}`,
        ...overrides,
    };
}

function fakeBlockchain() {
    const calls = { simulate: 0, write: 0, wait: 0 };
    const state: FakeState = {
        meter: {
            id: 1n,
            deviceId: stringToHex("ESP-001", { size: 32 }),
            publicKey: `0x${"22".repeat(32)}`,
            active: true,
            firmwareVersion: 1n,
            tamperDetected: false,
            lastSequence: 4n,
            lastTimestamp: 1_700_000_000n,
            lastEnergyWh: 0n,
        },
        latest: null,
        knownTransactions: new Set(),
        receipt: async () => ({ status: "success" }),
    };
    // Um registry distinto por teste mantém isolado o mapa de pendências do módulo.
    registryCounter += 1;
    const registryAddress = `0x${registryCounter.toString(16).padStart(40, "0")}` as Hex;

    const blockchain = {
        account: { address: "0x00000000000000000000000000000000000000aa" },
        registryAddress,
        transactionTimeoutMs: 5,
        publicClient: {
            readContract: async ({ functionName }: { functionName: string }) => {
                if ((functionName === "getMeter" || functionName === "meterForDeviceId") && state.readError) {
                    throw state.readError;
                }
                if (functionName === "getMeter") return { ...state.meter };
                if (functionName === "meterForDeviceId") return state.meterForDeviceId ?? state.meter.id;
                if (functionName === "getLatestReading" && state.latest) return { ...state.latest };
                throw new Error(`unexpected read ${functionName}`);
            },
            waitForTransactionReceipt: async ({ hash }: { hash: Hash }) => {
                calls.wait += 1;
                return state.receipt(hash);
            },
            getTransaction: async ({ hash }: { hash: Hash }) => {
                if (!state.knownTransactions.has(hash)) throw new TransactionNotFoundError({ hash });
                return { hash };
            },
        },
        walletClient: {
            simulateContract: async (request: unknown) => {
                calls.simulate += 1;
                if (state.simulateError) throw state.simulateError;
                return { request };
            },
            writeContract: async () => {
                calls.write += 1;
                const hash = `0x${calls.write.toString(16).padStart(64, "0")}` as Hash;
                state.knownTransactions.add(hash);
                return hash;
            },
        },
    } as unknown as Blockchain;

    // Simula a mineração da transação: o estado do contrato passa a refletir a leitura.
    const confirm = (confirmed: ValidatedReading) => {
        state.meter.lastSequence = confirmed.sequence;
        state.meter.lastTimestamp = confirmed.timestamp;
        state.meter.lastEnergyWh = confirmed.energyWh;
        state.latest = { sequence: confirmed.sequence, dataHash: computeReadingHash(confirmed) };
    };
    return { blockchain, state, calls, confirm };
}

function timeout(hash: Hash): Promise<never> {
    return Promise.reject(new WaitForTransactionReceiptTimeoutError({ hash }));
}

async function expectStatus(promise: Promise<unknown>, statusCode: number, message?: RegExp) {
    const error = await promise.then(() => undefined, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(BlockchainError);
    expect((error as BlockchainError).statusCode).toBe(statusCode);
    if (message) expect((error as BlockchainError).message).toMatch(message);
}

function revertError(errorName: string, functionName = "recordReading") {
    const data = encodeErrorResult({ abi, errorName });
    const revert = new ContractFunctionRevertedError({ abi, data, functionName });
    return new ContractFunctionExecutionError(revert, { abi, functionName, args: [] });
}

describe("device identity lookup (B2)", () => {
    it("maps an RPC failure reading the meter to a transient 502, so the device resends the same reading", async () => {
        const { blockchain, state, calls } = fakeBlockchain();
        state.readError = new Error("connection refused");
        await expectStatus(getDeviceIdentity(blockchain, 1n), 502, /Unable to read meter 1/);
        await expectStatus(getDeviceIdentityByDeviceId(blockchain, "ESP-001"), 502, /Unable to resolve client certificate device/);
        await expectStatus(recordReading(blockchain, reading()), 502);
        expect(calls.simulate).toBe(0);
    });

    it("keeps a contract revert and an unregistered device as a definitive 422", async () => {
        const { blockchain, state } = fakeBlockchain();
        state.readError = revertError("InvalidMeter", "getMeter");
        await expectStatus(getDeviceIdentity(blockchain, 99n), 422, /InvalidMeter/);

        state.readError = undefined;
        state.meterForDeviceId = 0n;
        await expectStatus(getDeviceIdentityByDeviceId(blockchain, "ESP-404"), 422, /not registered/);
    });
});

describe("recordReading reconciliation", () => {
    it("submits a new reading once and reports it as recorded", async () => {
        const { blockchain, calls } = fakeBlockchain();
        const result = await recordReading(blockchain, reading());

        expect(result.status).toBe("recorded");
        expect(result.transactionHash).toMatch(/^0x[0-9a-f]{64}$/);
        expect(result.dataHash).toBe(computeReadingHash(reading()));
        expect(calls.write).toBe(1);
    });

    it("treats a receipt timeout as unknown, waits on the same transaction, and acknowledges it once mined", async () => {
        const { blockchain, state, calls, confirm } = fakeBlockchain();
        state.receipt = timeout;

        await expectStatus(recordReading(blockchain, reading()), 504, /retry the same reading/);
        expect(calls.write).toBe(1);

        // Reenvio enquanto a transação ainda está pendente: nenhuma segunda transmissão.
        await expectStatus(recordReading(blockchain, reading()), 504);
        expect(calls.write).toBe(1);
        expect(calls.wait).toBe(2);

        confirm(reading());
        const result = await recordReading(blockchain, reading());
        expect(result).toEqual({ status: "already-recorded", transactionHash: null, dataHash: computeReadingHash(reading()) });
        expect(calls.write).toBe(1);
    });

    it("returns the original hash when the pending transaction confirms on a retry", async () => {
        const { blockchain, state, calls } = fakeBlockchain();
        state.receipt = timeout;
        await expectStatus(recordReading(blockchain, reading()), 504);

        state.receipt = async () => ({ status: "success" });
        const result = await recordReading(blockchain, reading());
        expect(result.status).toBe("recorded");
        expect(result.transactionHash).toBe(`0x${"1".padStart(64, "0")}`);
        expect(calls.write).toBe(1);
    });

    it("submits again when the node no longer knows the pending transaction", async () => {
        const { blockchain, state, calls } = fakeBlockchain();
        state.receipt = timeout;
        await expectStatus(recordReading(blockchain, reading()), 504);

        state.knownTransactions.clear();
        state.receipt = async () => ({ status: "success" });
        const result = await recordReading(blockchain, reading());
        expect(result.status).toBe("recorded");
        expect(calls.write).toBe(2);
    });

    it("acknowledges an exact resend of the latest confirmed reading without a transaction", async () => {
        const { blockchain, calls, confirm } = fakeBlockchain();
        confirm(reading());

        const result = await recordReading(blockchain, reading());
        expect(result.status).toBe("already-recorded");
        expect(calls.simulate).toBe(0);
        expect(calls.write).toBe(0);
    });

    it("rejects a different reading that reuses the confirmed sequence as a conflict, not a success", async () => {
        const { blockchain, calls, confirm } = fakeBlockchain();
        confirm(reading());

        await expectStatus(recordReading(blockchain, reading({ energyWh: 5300n })), 409, /sequence conflict/);
        expect(calls.write).toBe(0);
    });

    it("rejects a sequence that is behind the confirmed state", async () => {
        const { blockchain, calls, confirm } = fakeBlockchain();
        confirm(reading({ sequence: 6n }));

        await expectStatus(recordReading(blockchain, reading()), 409, /behind/);
        expect(calls.write).toBe(0);
    });

    it("rejects a decreasing energy counter and a non-increasing timestamp before simulating", async () => {
        const { blockchain, state, calls } = fakeBlockchain();
        state.meter.lastEnergyWh = 6000n;
        await expectStatus(recordReading(blockchain, reading()), 409, /energy counter decreased/);

        state.meter.lastEnergyWh = 0n;
        await expectStatus(recordReading(blockchain, reading({ timestamp: state.meter.lastTimestamp })), 409, /timestamp/);
        expect(calls.simulate).toBe(0);
    });

    it("maps a contract revert to a definitive 422 and an RPC failure to a transient 502", async () => {
        const { blockchain, state, calls } = fakeBlockchain();
        state.simulateError = revertError("FirmwareNotAuthorized");
        await expectStatus(recordReading(blockchain, reading()), 422, /FirmwareNotAuthorized/);

        state.simulateError = new Error("connection refused");
        await expectStatus(recordReading(blockchain, reading()), 502);
        expect(calls.write).toBe(0);
    });

    it("resolves a reverted receipt caused by an identical concurrent submission as already recorded", async () => {
        const { blockchain, state, confirm } = fakeBlockchain();
        state.receipt = async () => {
            confirm(reading());
            return { status: "reverted" };
        };

        const result = await recordReading(blockchain, reading());
        expect(result.status).toBe("already-recorded");
    });

    it("reports a reverted receipt that did not change the state as transient", async () => {
        const { blockchain, state } = fakeBlockchain();
        state.receipt = async () => ({ status: "reverted" });

        await expectStatus(recordReading(blockchain, reading()), 502, /reverted/);
    });
});
