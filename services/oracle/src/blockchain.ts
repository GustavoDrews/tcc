import energyRegistryAbiJson from "@tcc/abi/EnergyRegistry.json" with { type: "json" };
import "dotenv/config";
import { readFileSync } from "node:fs";
import {
    createPublicClient,
    createWalletClient,
    encodeAbiParameters,
    getAddress,
    http,
    isAddress,
    keccak256,
    parseAbiParameters,
    publicActions,
    type Abi,
    type Hash,
    type Hex
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { anvil } from "viem/chains";
import type { DeviceRegistration, OracleConfig, ValidatedReading } from "./types.js";

const energyRegistryAbi = energyRegistryAbiJson as Abi;
const dataHashParameters = parseAbiParameters(
    "uint256, uint256, uint256, uint256, uint256, uint256, uint16, uint256, bool",
);

interface MeterState {
    id: bigint;
    deviceId: Hex;
    active: boolean;
    firmwareVersion: bigint;
    tamperDetected: boolean;
    lastSequence: bigint;
    lastTimestamp: bigint;
}

export interface RecordedReading {
    transactionHash: Hash;
    dataHash: Hex;
}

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
    const bindHost = env.ORACLE_BIND_HOST?.trim() || "0.0.0.0";
    const tlsCertPath = env.TLS_CERT_PATH?.trim();
    const tlsKeyPath = env.TLS_KEY_PATH?.trim();
    const devicesPath = env.ORACLE_DEVICE_REGISTRY_PATH?.trim();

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
    if (!bindHost) throw new Error("ORACLE_BIND_HOST must not be empty");
    if (!tlsCertPath) throw new Error("Missing required configuration: TLS_CERT_PATH");
    if (!tlsKeyPath) throw new Error("Missing required configuration: TLS_KEY_PATH");
    if (!devicesPath) throw new Error("Missing required configuration: ORACLE_DEVICE_REGISTRY_PATH");

    return {
        rpcUrl,
        privateKey: privateKey as Hex,
        registryAddress: getAddress(registryAddress),
        port,
        bindHost,
        tlsCertPath,
        tlsKeyPath,
        devices: loadDeviceRegistry(devicesPath),
    };
}

function loadDeviceRegistry(path: string): Map<string, DeviceRegistration> {
    let entries: unknown;
    try {
        entries = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
        throw new Error(`Unable to read device registry: ${formatError(error)}`);
    }
    if (entries === null || typeof entries !== "object" || Array.isArray(entries)) {
        throw new Error("Device registry must be a JSON object");
    }

    const registry = new Map<string, DeviceRegistration>();
    for (const [deviceId, value] of Object.entries(entries)) {
        if (value === null || typeof value !== "object" || Array.isArray(value)) {
            throw new Error(`Invalid device registry entry: ${deviceId}`);
        }
        const entry = value as { meterId?: unknown; publicKey?: unknown };
        if (typeof entry.meterId !== "string" || !/^\d+$/.test(entry.meterId) || BigInt(entry.meterId) === 0n) {
            throw new Error(`Invalid meterId for registered device: ${deviceId}`);
        }
        if (typeof entry.publicKey !== "string") {
            throw new Error(`Missing publicKey for registered device: ${deviceId}`);
        }
        registry.set(deviceId, { meterId: BigInt(entry.meterId), publicKey: entry.publicKey });
    }
    return registry;
}

export function createBlockchain(config: OracleConfig) {
    const account = privateKeyToAccount(config.privateKey);
    const transport = http(config.rpcUrl);
    const publicClient = createPublicClient({ chain: anvil, transport });
    const walletClient = createWalletClient({ account, chain: anvil, transport }).extend(publicActions);

    return {
        account,
        publicClient,
        walletClient,
        registryAddress: config.registryAddress,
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

export async function recordReading(
    blockchain: ReturnType<typeof createBlockchain>,
    reading: ValidatedReading,
): Promise<RecordedReading> {
    const meter = await readMeter(blockchain, reading.meterId);
    if (meter.deviceId.toLowerCase() !== reading.deviceIdBytes32.toLowerCase()) {
        throw new BlockchainError("deviceId does not match the configured meter", 422);
    }
    if (!meter.active) throw new BlockchainError("meter is inactive", 422);
    if (meter.firmwareVersion === 0n) throw new BlockchainError("meter has no firmware configured", 422);
    if (reading.sequence <= meter.lastSequence) {
        throw new BlockchainError("sequence was already accepted", 409);
    }
    if (reading.timestamp <= meter.lastTimestamp) {
        throw new BlockchainError("timestamp must increase", 409);
    }

    const dataHash = keccak256(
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

    try {
        const { request } = await blockchain.walletClient.simulateContract({
            address: blockchain.registryAddress,
            abi: energyRegistryAbi,
            functionName: "recordReading",
            account: blockchain.account,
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
        const transactionHash = await blockchain.walletClient.writeContract(request);
        const receipt = await blockchain.publicClient.waitForTransactionReceipt({ hash: transactionHash });
        if (receipt.status !== "success") {
            throw new BlockchainError(`EnergyRegistry transaction reverted: ${transactionHash}`);
        }
        return { transactionHash, dataHash };
    } catch (error) {
        if (error instanceof BlockchainError) throw error;
        throw new BlockchainError(`EnergyRegistry rejected reading: ${formatError(error)}`);
    }
}

async function readMeter(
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

function formatError(error: unknown): string {
    if (error instanceof Error) return error.message;
    return String(error);
}
