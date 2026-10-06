import { readFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type RequestListener, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { TLSSocket } from "node:tls";
import { verifyDeviceSignature } from "./authentication.js";
import {
    assertOracleAuthorized,
    assertRegistryAvailable,
    BlockchainError,
    createBlockchain,
    getDeviceIdentity,
    loadConfig,
    provisionDevice,
    recordReading,
} from "./blockchain.js";
import { EnrollmentTokenStore } from "./enrollment-tokens.js";
import { verifyEnrollmentProof } from "./enrollment.js";
import type { ErrorResponse, OracleConfig, ReadingResponse, ValidatedEnrollment } from "./types.js";
import { validateEnrollmentPayload, validateReadingPayload, ValidationError } from "./validation.js";

const maxBodyBytes = 32 * 1024;
const deviceLocks = new Map<string, Promise<void>>();

class EnrollmentError extends Error {
    constructor(message: string, public readonly statusCode: number) {
        super(message);
        this.name = "EnrollmentError";
    }
}

export function createOracleHandler(config: OracleConfig): RequestListener {
    const blockchain = createBlockchain(config);
    const tokenStore = new EnrollmentTokenStore(config.enrollmentTokenPath);

    return async (request, response) => {
        try {
            if (request.method !== "POST" || (request.url !== "/readings" && request.url !== "/enrollment")) {
                sendJson(response, 404, { success: false, error: "Not found" });
                return;
            }

            if (request.url === "/enrollment") {
                if (!(request.socket instanceof TLSSocket) || !request.socket.encrypted) {
                    throw new EnrollmentError("enrollment requires HTTPS", 400);
                }
                const enrollment = validateEnrollmentPayload(await readJson(request));
                await withDeviceLock(`meter:${enrollment.meterId}`, async () => {
                    await enrollDevice(blockchain, tokenStore, enrollment);
                    sendJson(response, 201, {
                        success: true,
                        deviceId: enrollment.deviceId,
                        meterId: enrollment.meterId.toString(),
                        provisioned: true,
                    });
                });
                return;
            }

            const payload = await readJson(request);
            const reading = validateReadingPayload(payload);
            console.log(`[Oracle] Reading received: meter=${reading.meterId} device=${reading.deviceId} sequence=${reading.sequence}`);

            await withDeviceLock(reading.deviceId, async () => {
                await assertOracleAuthorized(blockchain);
                const identity = await getDeviceIdentity(blockchain, reading.meterId);
                if (identity.deviceId.toLowerCase() !== reading.deviceIdBytes32.toLowerCase()) {
                    throw new ValidationError("deviceId does not match registered meterId");
                }
                if (!identity.active) throw new ValidationError("meter is inactive");
                if (identity.publicKey === `0x${"00".repeat(32)}`) {
                    throw new ValidationError("device is not provisioned");
                }
                verifyDeviceSignature(reading, identity.publicKey);
                console.log(`[Oracle] Device signature verified: device=${reading.deviceId}`);
                console.log("[Oracle] Sending transaction...");
                const result = await recordReading(blockchain, reading);
                console.log(`[Oracle] Transaction confirmed: ${result.transactionHash}`);

                const body: ReadingResponse = {
                    success: true,
                    transactionHash: result.transactionHash,
                    deviceId: reading.deviceId,
                    sequence: reading.sequence.toString(),
                };
                sendJson(response, 201, body);
            });
        } catch (error) {
            const status = error instanceof EnrollmentError ? error.statusCode
                : error instanceof ValidationError ? 422
                    : error instanceof BlockchainError ? error.statusCode : 400;
            const message = error instanceof Error ? error.message : "Unexpected request error";
            const body: ErrorResponse = { success: false, error: message };
            sendJson(response, status, body);
            console.error(`[Oracle] Request failed: ${message}`);
        }
    };
}

async function enrollDevice(
    blockchain: ReturnType<typeof createBlockchain>,
    tokenStore: EnrollmentTokenStore,
    enrollment: ValidatedEnrollment,
): Promise<void> {
    const token = tokenStore.find(enrollment.enrollmentToken);
    if (!token) throw new EnrollmentError("enrollment token is invalid, expired, or already used", 401);
    if (token.meterId !== enrollment.meterId) throw new ValidationError("enrollment token does not match meterId");

    const identity = await getDeviceIdentity(blockchain, enrollment.meterId);
    if (!identity.active) throw new ValidationError("meter is inactive");
    if (identity.deviceId.toLowerCase() !== enrollment.deviceIdBytes32.toLowerCase()) {
        throw new ValidationError("deviceId does not match registered meterId");
    }
    if (identity.publicKey !== `0x${"00".repeat(32)}`) {
        throw new EnrollmentError("meter is already provisioned", 409);
    }

    verifyEnrollmentProof(enrollment);
    await assertOracleAuthorized(blockchain);
    await provisionDevice(blockchain, enrollment.meterId, enrollment.publicKey);
    tokenStore.consume(enrollment.enrollmentToken);
    console.log(`[Oracle] Device provisioned: meter=${enrollment.meterId} device=${enrollment.deviceId}`);
}

export function createOracleHttpServer(config: OracleConfig) {
    return createHttpServer(createOracleHandler(config));
}

export function createOracleServer(config: OracleConfig) {
    return createHttpsServer({
        cert: readFileSync(config.tlsCertPath),
        key: readFileSync(config.tlsKeyPath),
    }, createOracleHandler(config));
}

async function withDeviceLock(deviceId: string, operation: () => Promise<void>): Promise<void> {
    const previous = deviceLocks.get(deviceId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const queued = previous.then(() => current);
    deviceLocks.set(deviceId, queued);
    await previous;
    try {
        await operation();
    } finally {
        release();
        if (deviceLocks.get(deviceId) === queued) deviceLocks.delete(deviceId);
    }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;

    for await (const chunk of request) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > maxBodyBytes) throw new ValidationError("request body is too large");
        chunks.push(buffer);
    }

    try {
        return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
        throw new ValidationError("request body must contain valid JSON");
    }
}

function sendJson(response: ServerResponse, statusCode: number, body: ReadingResponse | ErrorResponse | { success: true; deviceId: string; meterId: string; provisioned: true } | { success: false; error: string }) {
    const content = JSON.stringify(body);
    response.writeHead(statusCode, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(content),
    });
    response.end(content);
}

export async function startServer() {
    const config = loadConfig();
    const blockchain = createBlockchain(config);
    await assertRegistryAvailable(blockchain);

    const server = createOracleServer(config);
    server.listen(config.port, config.bindHost, () => {
        console.log(`[Oracle] HTTPS server started on ${config.bindHost}:${config.port}`);
        console.log(`[Oracle] Wallet: ${blockchain.account.address}`);
        console.log(`[Oracle] EnergyRegistry: ${config.registryAddress}`);
    });
    return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
    startServer().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[Oracle] Startup failed: ${message}`);
        process.exitCode = 1;
    });
}
