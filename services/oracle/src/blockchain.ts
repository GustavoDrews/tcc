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
// Mesma ordem e tipos de EnergyRegistry.computeDataHash (dataHash on-chain, distinto do hash canônico assinado).
const dataHashParameters = parseAbiParameters(
    "uint256, uint256, uint256, uint256, uint256, uint256, uint16, uint256, bool",
);

/** Subconjunto de `EnergyRegistry.Meter` usado pelo Oracle. */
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

/** Configuração remota vigente on-chain; `targetFirmware` é null sem firmware atribuído ou se ele foi revogado. */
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
    // Null quando a leitura foi confirmada por uma requisição anterior cujo hash de transação este processo não conhece.
    transactionHash: Hash | null;
    dataHash: Hex;
}

export type Blockchain = ReturnType<typeof createBlockchain>;

interface PendingSubmission {
    sequence: bigint;
    dataHash: Hex;
    transactionHash: Hash;
}

// Melhor esforço, por processo: evita transmitir uma segunda transação para uma leitura ainda em andamento.
// A correção após um reinício não depende disso, porque toda requisição relê o estado confirmado on-chain.
const pendingSubmissions = new Map<string, PendingSubmission>();

/** Falha ligada ao RPC ou ao contrato, com o código HTTP que o handler deve devolver (padrão 502 = transitória). */
export class BlockchainError extends Error {
    constructor(message: string, public readonly statusCode = 502) {
        super(message);
        this.name = "BlockchainError";
    }
}

/**
 * Lê e valida a configuração das variáveis de ambiente (ver tabela em `services/oracle/README.md`).
 * @throws Error com o nome da variável inválida ou ausente.
 */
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

/** Cria os clientes viem (leitura e escrita) com a conta do Oracle. */
export function createBlockchain(config: OracleConfig) {
    const account = privateKeyToAccount(config.privateKey);
    const transport = http(config.rpcUrl);
    // O Anvil >= 1.8 minera depois que eth_sendRawTransaction retorna, então o recibo costuma exigir uma segunda
    // consulta; o intervalo padrão de 4 s do viem deixaria pouca margem sob o timeout HTTP de 5 s do ESP32.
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

/** Confirma que há bytecode no endereço configurado. @throws BlockchainError 500 sem bytecode, 502 sem RPC. */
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

/** Confirma que a carteira do Oracle está em `authorizedOracles`. @throws BlockchainError 502 */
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
 * Registra uma leitura de forma idempotente.
 *
 * Contrato de status HTTP com o dispositivo: 201/200 = confirmada on-chain (parar de reenviar); 502/504 = transitório,
 * reenviar o mesmo payload; 409/422 = rejeição definitiva deste payload.
 * Um timeout de recibo nunca é tratado como falha: a transação ainda pode ser minerada, e a próxima requisição da
 * mesma leitura se reconcilia com o estado confirmado on-chain antes de transmitir qualquer coisa.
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
        // O nó não conhece mais a transação anterior (por exemplo, após reiniciar): envia de novo.
        pendingSubmissions.delete(key);
    }

    let transactionHash: Hash;
    try {
        const { request } = await blockchain.walletClient.simulateContract({
            address: blockchain.registryAddress,
            abi: energyRegistryAbi,
            functionName: "recordReading",
            account: blockchain.account,
            // Um Anvil ocioso não minera blocos, então "latest" mantém o timestamp do último bloco (horas atrás com
            // período de 24 h) e a checagem de timestamp futuro rejeitaria uma leitura atual. O bloco minerado usa
            // o horário atual, que "pending" reflete.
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
        // O estado pode ter avançado entre a reconciliação e a simulação (um envio idêntico concorrente).
        const raced = await reconcileConfirmedReading(blockchain, reading, await getDeviceIdentity(blockchain, reading.meterId), dataHash);
        if (raced) return raced;
        throw new BlockchainError(`EnergyRegistry rejected reading: ${reason}`, 422);
    }

    pendingSubmissions.set(key, { sequence: reading.sequence, dataHash, transactionHash });
    return awaitSubmission(blockchain, reading, dataHash, transactionHash);
}

/** Aguarda o recibo; timeout → 504 (reenviar), revert → reconcilia e, se não confirmada, 502. */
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
        // Mantém a entrada pendente: a transação foi transmitida e ainda pode ser minerada.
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
 * Retorna um resultado quando esta leitura exata (medidor, sequence e dataHash) já é a última confirmada.
 * Retorna null quando a sequence ainda não foi usada. Lança 409 em qualquer outro conflito.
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

/** Calcula o `dataHash` on-chain (`keccak256(abi.encode(...))`), idêntico a `EnergyRegistry.computeDataHash`. */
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

/** Nome do erro customizado de um revert do contrato; `undefined` quando a falha não é revert (RPC, rede). */
function revertReason(error: unknown): string | undefined {
    if (!(error instanceof BaseError)) return undefined;
    const revert = error.walk((cause) => cause instanceof ContractFunctionRevertedError);
    if (!(revert instanceof ContractFunctionRevertedError)) return undefined;
    return revert.data?.errorName ?? revert.reason ?? "reverted";
}

// A chave inclui o endereço do contrato para não misturar implantações diferentes no mesmo processo.
function pendingKey(blockchain: Blockchain, meterId: bigint): string {
    return `${blockchain.registryAddress.toLowerCase()}:${meterId}`;
}

/**
 * Lê o medidor on-chain.
 * @throws BlockchainError 422 quando o contrato reverte (por exemplo `InvalidMeter`); 502 em falha de RPC ou rede,
 *         que é transitória: o ESP32 reenvia o mesmo payload.
 */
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
        throw new BlockchainError(`Unable to read meter ${meterId}: ${formatError(error)}`, identityFailureStatus(error));
    }
}

/** Resolve o medidor pelo `deviceId` do certificado. @throws BlockchainError 422 se não registrado ou em revert; 502 em falha de RPC. */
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
        throw new BlockchainError(`Unable to resolve client certificate device: ${formatError(error)}`, identityFailureStatus(error));
    }
}

// Revert do contrato é resposta definitiva sobre este medidor (422); qualquer outra falha é transitória (502).
function identityFailureStatus(error: unknown): number {
    return revertReason(error) === undefined ? 502 : 422;
}

/** Lê a configuração remota que a distribuidora definiu on-chain para um medidor. */
export async function getDeviceConfig(blockchain: Blockchain, meter: MeterState): Promise<DeviceConfig> {
    const reportIntervalSeconds = await readContract<bigint>(blockchain, "reportIntervalSeconds", [meter.id]);
    if (meter.firmwareVersion === 0n) return { targetFirmware: null, reportIntervalSeconds };
    const firmware = await readContract<FirmwareState>(blockchain, "getFirmware", [meter.firmwareVersion]);
    // Um alvo revogado nunca é oferecido para instalação (as leituras também são rejeitadas até ele ser substituído).
    if (!firmware.authorized) return { targetFirmware: null, reportIntervalSeconds };
    return {
        targetFirmware: { version: firmware.version, firmwareHash: firmware.firmwareHash, securityVersion: firmware.securityVersion },
        reportIntervalSeconds,
    };
}

/**
 * Registra on-chain a versão e o SHA-256 da imagem declarados pelo dispositivo, só quando algum difere do último
 * registro, para que a consulta periódica de configuração não gere uma transação por requisição. O contrato compara
 * o hash com o registrado para a versão e bloqueia leituras em divergência.
 */
export async function syncRunningFirmware(
    blockchain: Blockchain,
    meterId: bigint,
    version: bigint,
    imageHash: Hex,
): Promise<"unchanged" | "recorded" | "rejected"> {
    const [recordedVersion, recordedHash] = await Promise.all([
        readContract<bigint>(blockchain, "runningFirmwareVersion", [meterId]),
        readContract<Hex>(blockchain, "runningFirmwareHash", [meterId]),
    ]);
    if (recordedVersion === version && recordedHash.toLowerCase() === imageHash.toLowerCase()) return "unchanged";
    let transactionHash: Hash;
    try {
        const { request } = await blockchain.walletClient.simulateContract({
            address: blockchain.registryAddress,
            abi: energyRegistryAbi,
            functionName: "reportRunningFirmware",
            account: blockchain.account,
            args: [meterId, version, imageHash],
        });
        transactionHash = await blockchain.walletClient.writeContract(request);
    } catch (error) {
        const reason = revertReason(error);
        if (reason === undefined) throw new BlockchainError(`Unable to report running firmware: ${formatError(error)}`, 502);
        // Por exemplo FirmwareNotFound: um build nunca registrado. Vai para o log; não é fatal para a consulta de configuração.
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

/**
 * Envia `provisionDevice` e aguarda o recibo (sem timeout explícito: usa o padrão do viem).
 * @throws BlockchainError 502 em revert ou falha de RPC.
 */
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
