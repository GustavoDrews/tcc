import energyRegistryAbiJson from "@tcc/abi/EnergyRegistry.json" with { type: "json" };
import "dotenv/config";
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
    stringToHex,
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
    const enrollmentPortText = env.ORACLE_ENROLLMENT_PORT?.trim() || "3002";
    const bindHost = env.ORACLE_BIND_HOST?.trim() || "0.0.0.0";
    const tlsCertPath = env.TLS_CERT_PATH?.trim();
    const tlsKeyPath = env.TLS_KEY_PATH?.trim();
    const tlsClientCaPath = env.TLS_CLIENT_CA_PATH?.trim();
    const enrollmentCsrDirectory = env.ORACLE_ENROLLMENT_CSR_DIR?.trim() || "./data/client-csrs";
    const enrollmentTokenPath = env.ORACLE_ENROLLMENT_TOKEN_PATH?.trim() || "./data/enrollment-tokens.json";
    const enrollmentTokenTtlSeconds = Number(env.ORACLE_ENROLLMENT_TOKEN_TTL_SECONDS?.trim() || "900");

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
    };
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
    const meter = await getDeviceIdentity(blockchain, reading.meterId);
    if (meter.deviceId.toLowerCase() !== reading.deviceIdBytes32.toLowerCase()) {
        throw new BlockchainError("deviceId does not match the registered meter", 422);
    }
    if (!meter.active) throw new BlockchainError("meter is inactive", 422);
    if (meter.publicKey === `0x${"00".repeat(32)}`) throw new BlockchainError("device is not provisioned", 422);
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
