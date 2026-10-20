import energyRegistryAbiJson from "@tcc/abi/EnergyRegistry.json" with { type: "json" };
import "dotenv/config";
import {
    BaseError,
    ContractFunctionRevertedError,
    createPublicClient,
    createWalletClient,
    encodeAbiParameters,
    getAddress,
    http,
    isAddress,
    keccak256,
    parseAbiParameters,
    publicActions,
    stringToHex,
    TransactionNotFoundError,
    WaitForTransactionReceiptTimeoutError,
    type Abi,
    type Hash,
    type Hex
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { anvil } from "viem/chains";
import type { OracleConfig, ValidatedReading } from "./types.js";

const energyRegistryAbi = energyRegistryAbiJson as Abi;
const dataHashParameters = parseAbiParameters(
    "uint256, uint256, uint256, uint256, uint256, uint256, uint16, uint256, bool",
);

interface MeterState {
    id: bigint;
    deviceId: Hex;
    publicKey: Hex;
    active: boolean;
    firmwareVersion: bigint;
    tamperDetected: boolean;
    lastSequence: bigint;
    lastTimestamp: bigint;
    lastEnergyWh: bigint;
}

interface FirmwareState {
    version: bigint;
    firmwareHash: Hex;
    securityVersion: bigint;
    authorized: boolean;
}

export interface DeviceConfig {
    targetFirmware: { version: bigint; firmwareHash: Hex; securityVersion: bigint } | null;
    reportIntervalSeconds: bigint;
}

interface LatestReading {
    sequence: bigint;
    dataHash: Hex;
}

export interface RecordedReading {
    status: "recorded" | "already-recorded";
    // Null when the reading was confirmed by an earlier request whose transaction hash this process does not know.
    transactionHash: Hash | null;
    dataHash: Hex;
}

export type Blockchain = ReturnType<typeof createBlockchain>;

interface PendingSubmission {
    sequence: bigint;
    dataHash: Hex;
    transactionHash: Hash;
}

// Best-effort, per process: avoids broadcasting a second transaction for a reading that is still in flight.
// Correctness after a restart does not depend on it, because every request re-reads the confirmed state on-chain.
const pendingSubmissions = new Map<string, PendingSubmission>();

export class BlockchainError extends Error {
    constructor(message: string, public readonly statusCode = 502) {
        super(message);
        this.name = "BlockchainError";
    }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): OracleConfig {
    const rpcUrl = env.ORACLE_RPC_URL?.trim();
    const privateKey = env.ORACLE_PRIVATE_KEY?.trim();
    const registryAddress = env.ENERGY_REGISTRY_ADDRESS?.trim();
    const portText = env.ORACLE_PORT?.trim() || "3001";
    const enrollmentPortText = env.ORACLE_ENROLLMENT_PORT?.trim() || "3002";
    const bindHost = env.ORACLE_BIND_HOST?.trim() || "0.0.0.0";
    const tlsCertPath = env.TLS_CERT_PATH?.trim();
    const tlsKeyPath = env.TLS_KEY_PATH?.trim();
    const tlsClientCaPath = env.TLS_CLIENT_CA_PATH?.trim();
    const enrollmentCsrDirectory = env.ORACLE_ENROLLMENT_CSR_DIR?.trim() || "./data/client-csrs";
    const enrollmentTokenPath = env.ORACLE_ENROLLMENT_TOKEN_PATH?.trim() || "./data/enrollment-tokens.json";
    const enrollmentTokenTtlSeconds = Number(env.ORACLE_ENROLLMENT_TOKEN_TTL_SECONDS?.trim() || "900");
    const transactionTimeoutMs = Number(env.ORACLE_TRANSACTION_TIMEOUT_MS?.trim() || "30000");

    if (!rpcUrl) throw new Error("Missing required configuration: ORACLE_RPC_URL");
    if (!privateKey || !/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
        throw new Error("ORACLE_PRIVATE_KEY must be a 32-byte 0x-prefixed hex key");
    }
    if (!registryAddress || !isAddress(registryAddress)) {
        throw new Error("ENERGY_REGISTRY_ADDRESS must be a valid EVM address");
    }

    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("ORACLE_PORT must be an integer from 1 to 65535");
    }
    const enrollmentPort = Number(enrollmentPortText);
    if (!Number.isInteger(enrollmentPort) || enrollmentPort < 1 || enrollmentPort > 65535) {
        throw new Error("ORACLE_ENROLLMENT_PORT must be an integer from 1 to 65535");
    }
    if (port === enrollmentPort) throw new Error("ORACLE_ENROLLMENT_PORT must differ from ORACLE_PORT");
    if (!bindHost) throw new Error("ORACLE_BIND_HOST must not be empty");
    if (!tlsCertPath) throw new Error("Missing required configuration: TLS_CERT_PATH");
    if (!tlsKeyPath) throw new Error("Missing required configuration: TLS_KEY_PATH");
    if (!tlsClientCaPath) throw new Error("Missing required configuration: TLS_CLIENT_CA_PATH");
    if (!Number.isSafeInteger(enrollmentTokenTtlSeconds) || enrollmentTokenTtlSeconds < 1) {
        throw new Error("ORACLE_ENROLLMENT_TOKEN_TTL_SECONDS must be a positive integer");
    }
    if (!Number.isSafeInteger(transactionTimeoutMs) || transactionTimeoutMs < 1) {
        throw new Error("ORACLE_TRANSACTION_TIMEOUT_MS must be a positive integer");
    }

    return {
        rpcUrl,
        privateKey: privateKey as Hex,
        registryAddress: getAddress(registryAddress),
        port,
        enrollmentPort,
        bindHost,
        tlsCertPath,
        tlsKeyPath,
        tlsClientCaPath,
        enrollmentCsrDirectory,
        enrollmentTokenPath,
        enrollmentTokenTtlSeconds,
        transactionTimeoutMs,
    };
}

export function createBlockchain(config: OracleConfig) {
    const account = privateKeyToAccount(config.privateKey);
    const transport = http(config.rpcUrl);
    // Anvil >= 1.8 mines after eth_sendRawTransaction returns, so the receipt usually needs a second poll; viem's
    // default 4 s interval would leave little room under the ESP32's 5 s HTTP timeout.
    const publicClient = createPublicClient({ chain: anvil, transport, pollingInterval: 1_000 });
    const walletClient = createWalletClient({ account, chain: anvil, transport }).extend(publicActions);

    return {
        account,
        publicClient,
        walletClient,
        registryAddress: config.registryAddress,
        transactionTimeoutMs: config.transactionTimeoutMs,
    };
}

export async function assertRegistryAvailable(blockchain: ReturnType<typeof createBlockchain>) {
    try {
        const bytecode = await blockchain.publicClient.getBytecode({ address: blockchain.registryAddress });
        if (!bytecode) {
            throw new BlockchainError("EnergyRegistry has no bytecode at configured address", 500);
        }
    } catch (error) {
        if (error instanceof BlockchainError) throw error;
        throw new BlockchainError(`Unable to reach EnergyRegistry: ${formatError(error)}`, 502);
    }
}

export async function assertOracleAuthorized(blockchain: ReturnType<typeof createBlockchain>) {
    try {
        const authorized = await blockchain.publicClient.readContract({
            address: blockchain.registryAddress,
            abi: energyRegistryAbi,
            functionName: "authorizedOracles",
            args: [blockchain.account.address],
        });
        if (!authorized) {
            throw new BlockchainError(`Oracle wallet ${blockchain.account.address} is not authorized`, 502);
        }
    } catch (error) {
        if (error instanceof BlockchainError) throw error;
        throw new BlockchainError(`Unable to verify Oracle authorization: ${formatError(error)}`);
    }
}

/**
 * Records a reading idempotently.
 *
 * HTTP status contract with the device: 201/200 = confirmed on-chain (stop retrying); 502/504 = transient,
 * resend the same payload; 409/422 = definitive rejection of this payload.
 * A receipt timeout is never treated as failure: the transaction may still be mined, and the next request for the
 * same reading reconciles against the confirmed on-chain state before broadcasting anything.
 */
export async function recordReading(blockchain: Blockchain, reading: ValidatedReading): Promise<RecordedReading> {
    const dataHash = computeReadingHash(reading);
    const meter = await getDeviceIdentity(blockchain, reading.meterId);
    if (meter.deviceId.toLowerCase() !== reading.deviceIdBytes32.toLowerCase()) {
        throw new BlockchainError("deviceId does not match the registered meter", 422);
    }
    if (!meter.active) throw new BlockchainError("meter is inactive", 422);
    if (meter.publicKey === `0x${"00".repeat(32)}`) throw new BlockchainError("device is not provisioned", 422);
    if (meter.firmwareVersion === 0n) throw new BlockchainError("meter has no firmware configured", 422);

    const confirmed = await reconcileConfirmedReading(blockchain, reading, meter, dataHash);
    if (confirmed) return confirmed;

    if (reading.timestamp <= meter.lastTimestamp) {
        throw new BlockchainError("timestamp must increase", 409);
    }
    if (reading.energyWh < meter.lastEnergyWh) {
        throw new BlockchainError("energy counter decreased", 409);
    }

    const key = pendingKey(blockchain, reading.meterId);
    const pending = pendingSubmissions.get(key);
    if (pending && pending.sequence === reading.sequence && pending.dataHash === dataHash) {
        if (await isTransactionKnown(blockchain, pending.transactionHash)) {
            return awaitSubmission(blockchain, reading, dataHash, pending.transactionHash);
        }
        // The node no longer knows the earlier transaction (for example after a node restart): submit again.
        pendingSubmissions.delete(key);
    }

    let transactionHash: Hash;
    try {
        const { request } = await blockchain.walletClient.simulateContract({
            address: blockchain.registryAddress,
            abi: energyRegistryAbi,
            functionName: "recordReading",
            account: blockchain.account,
            // An idle Anvil mines no blocks, so "latest" keeps the last block's timestamp (hours old with a 24 h
            // report period) and the timestamp-skew check would reject a current reading. The mined block uses
            // the current time, which "pending" reflects.
            blockTag: "pending",
            args: [
                reading.meterId,
                reading.timestamp,
                reading.voltageMv,
                reading.currentMa,
                reading.activePowerMw,
                reading.energyWh,
                reading.powerFactor,
                reading.sequence,
                reading.tamperDetected,
                dataHash,
            ],
        });
        transactionHash = await blockchain.walletClient.writeContract(request);
    } catch (error) {
        const reason = revertReason(error);
        if (reason === undefined) {
            throw new BlockchainError(`Unable to submit reading: ${formatError(error)}`, 502);
        }
        // The state may have advanced between the reconciliation and the simulation (a concurrent identical submission).
        const raced = await reconcileConfirmedReading(blockchain, reading, await getDeviceIdentity(blockchain, reading.meterId), dataHash);
        if (raced) return raced;
        throw new BlockchainError(`EnergyRegistry rejected reading: ${reason}`, 422);
    }

    pendingSubmissions.set(key, { sequence: reading.sequence, dataHash, transactionHash });
    return awaitSubmission(blockchain, reading, dataHash, transactionHash);
}

async function awaitSubmission(
    blockchain: Blockchain,
    reading: ValidatedReading,
    dataHash: Hex,
    transactionHash: Hash,
): Promise<RecordedReading> {
    const key = pendingKey(blockchain, reading.meterId);
    let status: "success" | "reverted";
    try {
        const receipt = await blockchain.publicClient.waitForTransactionReceipt({
            hash: transactionHash,
            timeout: blockchain.transactionTimeoutMs,
        });
        status = receipt.status;
    } catch (error) {
        // Keep the pending entry: the transaction was broadcast and may still be mined.
        if (error instanceof WaitForTransactionReceiptTimeoutError) {
            throw new BlockchainError(`transaction confirmation timed out, retry the same reading: ${transactionHash}`, 504);
        }
        throw new BlockchainError(`Unable to confirm transaction ${transactionHash}: ${formatError(error)}`, 502);
    }

    pendingSubmissions.delete(key);
    if (status === "success") return { status: "recorded", transactionHash, dataHash };

    const confirmed = await reconcileConfirmedReading(blockchain, reading, await getDeviceIdentity(blockchain, reading.meterId), dataHash);
    if (confirmed) return confirmed;
    throw new BlockchainError(`EnergyRegistry transaction reverted, retry the same reading: ${transactionHash}`, 502);
}

/**
 * Returns a result when this exact reading (meter, sequence and dataHash) is already the latest confirmed reading.
 * Returns null when the sequence is still unused. Throws 409 for any other conflict.
 */
async function reconcileConfirmedReading(
    blockchain: Blockchain,
    reading: ValidatedReading,
    meter: MeterState,
    dataHash: Hex,
): Promise<RecordedReading | null> {
    if (reading.sequence > meter.lastSequence) return null;
    if (reading.sequence < meter.lastSequence) {
        throw new BlockchainError("sequence is behind the meter's confirmed state", 409);
    }

    const latest = await readContract<LatestReading>(blockchain, "getLatestReading", [reading.meterId]);
    if (latest.sequence !== reading.sequence || latest.dataHash.toLowerCase() !== dataHash.toLowerCase()) {
        throw new BlockchainError("sequence conflict: a different reading was already recorded with this sequence", 409);
    }
    pendingSubmissions.delete(pendingKey(blockchain, reading.meterId));
    return { status: "already-recorded", transactionHash: null, dataHash };
}

export function computeReadingHash(reading: ValidatedReading): Hex {
    return keccak256(
        encodeAbiParameters(dataHashParameters, [
            reading.meterId,
            reading.timestamp,
            reading.voltageMv,
            reading.currentMa,
            reading.activePowerMw,
            reading.energyWh,
            reading.powerFactor,
            reading.sequence,
            reading.tamperDetected,
        ]),
    );
}

async function isTransactionKnown(blockchain: Blockchain, hash: Hash): Promise<boolean> {
    try {
        await blockchain.publicClient.getTransaction({ hash });
        return true;
    } catch (error) {
        if (error instanceof TransactionNotFoundError) return false;
        throw new BlockchainError(`Unable to look up pending transaction ${hash}: ${formatError(error)}`, 502);
    }
}

async function readContract<T>(blockchain: Blockchain, functionName: string, args: readonly unknown[]): Promise<T> {
    try {
        return await blockchain.publicClient.readContract({
            address: blockchain.registryAddress,
            abi: energyRegistryAbi,
            functionName,
            args,
        }) as T;
    } catch (error) {
        throw new BlockchainError(`Unable to read ${functionName}: ${formatError(error)}`, 502);
    }
}

function revertReason(error: unknown): string | undefined {
    if (!(error instanceof BaseError)) return undefined;
    const revert = error.walk((cause) => cause instanceof ContractFunctionRevertedError);
    if (!(revert instanceof ContractFunctionRevertedError)) return undefined;
    return revert.data?.errorName ?? revert.reason ?? "reverted";
}

function pendingKey(blockchain: Blockchain, meterId: bigint): string {
    return `${blockchain.registryAddress.toLowerCase()}:${meterId}`;
}

export async function getDeviceIdentity(
    blockchain: ReturnType<typeof createBlockchain>,
    meterId: bigint,
): Promise<MeterState> {
    try {
        const meter = await blockchain.publicClient.readContract({
            address: blockchain.registryAddress,
            abi: energyRegistryAbi,
            functionName: "getMeter",
            args: [meterId],
        });
        return meter as MeterState;
    } catch (error) {
        throw new BlockchainError(`Unable to read meter ${meterId}: ${formatError(error)}`, 422);
    }
}

export async function getDeviceIdentityByDeviceId(
    blockchain: ReturnType<typeof createBlockchain>,
    deviceId: string,
): Promise<MeterState> {
    const deviceIdBytes32 = stringToHex(deviceId, { size: 32 });
    try {
        const meterId = await blockchain.publicClient.readContract({
            address: blockchain.registryAddress,
            abi: energyRegistryAbi,
            functionName: "meterForDeviceId",
            args: [deviceIdBytes32],
        }) as bigint;
        if (meterId === 0n) throw new BlockchainError("client certificate device is not registered", 422);
        return await getDeviceIdentity(blockchain, meterId);
    } catch (error) {
        if (error instanceof BlockchainError) throw error;
        throw new BlockchainError(`Unable to resolve client certificate device: ${formatError(error)}`, 422);
    }
}

/** Reads the remote configuration the distributor set on-chain for one meter. */
export async function getDeviceConfig(blockchain: Blockchain, meter: MeterState): Promise<DeviceConfig> {
    const reportIntervalSeconds = await readContract<bigint>(blockchain, "reportIntervalSeconds", [meter.id]);
    if (meter.firmwareVersion === 0n) return { targetFirmware: null, reportIntervalSeconds };
    const firmware = await readContract<FirmwareState>(blockchain, "getFirmware", [meter.firmwareVersion]);
    // A revoked target is never offered for installation (readings are also rejected until it is replaced).
    if (!firmware.authorized) return { targetFirmware: null, reportIntervalSeconds };
    return {
        targetFirmware: { version: firmware.version, firmwareHash: firmware.firmwareHash, securityVersion: firmware.securityVersion },
        reportIntervalSeconds,
    };
}

/**
 * Records on-chain the firmware version the device declared, only when it differs from the last recorded one,
 * so the periodic configuration poll does not create one transaction per request.
 */
export async function syncRunningFirmware(
    blockchain: Blockchain,
    meterId: bigint,
    version: bigint,
): Promise<"unchanged" | "recorded" | "rejected"> {
    const recorded = await readContract<bigint>(blockchain, "runningFirmwareVersion", [meterId]);
    if (recorded === version) return "unchanged";
    let transactionHash: Hash;
    try {
        const { request } = await blockchain.walletClient.simulateContract({
            address: blockchain.registryAddress,
            abi: energyRegistryAbi,
            functionName: "reportRunningFirmware",
            account: blockchain.account,
            args: [meterId, version],
        });
        transactionHash = await blockchain.walletClient.writeContract(request);
    } catch (error) {
        const reason = revertReason(error);
        if (reason === undefined) throw new BlockchainError(`Unable to report running firmware: ${formatError(error)}`, 502);
        // For example FirmwareNotFound: a build that was never registered. Logged, not fatal for the configuration poll.
        console.warn(`[Oracle] Running firmware not recorded: meter=${meterId} version=${version} reason=${reason}`);
        return "rejected";
    }
    const receipt = await blockchain.publicClient.waitForTransactionReceipt({
        hash: transactionHash,
        timeout: blockchain.transactionTimeoutMs,
    });
    if (receipt.status !== "success") {
        throw new BlockchainError(`reportRunningFirmware transaction reverted: ${transactionHash}`, 502);
    }
    return "recorded";
}

export async function provisionDevice(
    blockchain: ReturnType<typeof createBlockchain>,
    meterId: bigint,
    publicKey: Hex,
): Promise<Hash> {
    try {
        const { request } = await blockchain.walletClient.simulateContract({
            address: blockchain.registryAddress,
            abi: energyRegistryAbi,
            functionName: "provisionDevice",
            account: blockchain.account,
            args: [meterId, publicKey],
        });
        const transactionHash = await blockchain.walletClient.writeContract(request);
        const receipt = await blockchain.publicClient.waitForTransactionReceipt({ hash: transactionHash });
        if (receipt.status !== "success") {
            throw new BlockchainError(`EnergyRegistry enrollment transaction reverted: ${transactionHash}`);
        }
        return transactionHash;
    } catch (error) {
        if (error instanceof BlockchainError) throw error;
        throw new BlockchainError(`EnergyRegistry rejected enrollment: ${formatError(error)}`);
    }
}

function formatError(error: unknown): string {
    if (error instanceof Error) return error.message;
    return String(error);
}
