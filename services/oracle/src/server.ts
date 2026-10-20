import { X509Certificate } from "node:crypto";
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
    getDeviceConfig,
    getDeviceIdentity,
    getDeviceIdentityByDeviceId,
    loadConfig,
    provisionDevice,
    recordReading,
    syncRunningFirmware,
} from "./blockchain.js";
import { storeEnrollmentCsr, verifyEnrollmentCsr } from "./enrollment-csr.js";
import { EnrollmentTokenStore } from "./enrollment-tokens.js";
import { verifyEnrollmentProof } from "./enrollment.js";
import type { DeviceConfigResponse, ErrorResponse, OracleConfig, ReadingResponse, ValidatedEnrollment } from "./types.js";
import { validateDeviceConfigPayload, validateEnrollmentPayload, validateReadingPayload, ValidationError } from "./validation.js";

const maxBodyBytes = 32 * 1024;
const deviceLocks = new Map<string, Promise<void>>();

class EnrollmentError extends Error {
    constructor(message: string, public readonly statusCode: number) {
        super(message);
        this.name = "EnrollmentError";
    }
}

export function createOracleHandler(config: OracleConfig, route: "readings" | "enrollment" = "readings"): RequestListener {
    const blockchain = createBlockchain(config);
    const tokenStore = new EnrollmentTokenStore(config.enrollmentTokenPath);

    return async (request, response) => {
        try {
            const paths = route === "readings" ? ["/readings", "/device-config"] : ["/enrollment"];
            if (request.method !== "POST" || !paths.includes(request.url ?? "")) {
                sendJson(response, 404, { success: false, error: "Not found" });
                return;
            }

            if (route === "enrollment") {
                if (!(request.socket instanceof TLSSocket) || !request.socket.encrypted) {
                    throw new EnrollmentError("enrollment requires HTTPS", 400);
                }
                const enrollment = validateEnrollmentPayload(await readJson(request));
                await withDeviceLock(`meter:${enrollment.meterId}`, async () => {
                    await enrollDevice(blockchain, tokenStore, config, enrollment);
                    sendJson(response, 201, {
                        success: true,
                        deviceId: enrollment.deviceId,
                        meterId: enrollment.meterId.toString(),
                        provisioned: true,
                    });
                });
                return;
            }

            const certificateDeviceId = getAuthenticatedDeviceId(request);
            if (request.url === "/device-config") {
                await serveDeviceConfig(blockchain, certificateDeviceId, await readJson(request), response);
                return;
            }
            await assertOracleAuthorized(blockchain);
            const certificateIdentity = await getDeviceIdentityByDeviceId(blockchain, certificateDeviceId);
            if (!certificateIdentity.active) throw new ValidationError("meter is inactive");
            if (certificateIdentity.publicKey === `0x${"00".repeat(32)}`) {
                throw new ValidationError("device is not provisioned");
            }

            const payload = await readJson(request);
            const reading = validateReadingPayload(payload);
            if (reading.deviceId !== certificateDeviceId) {
                throw new ValidationError("deviceId does not match client certificate identity");
            }
            if (reading.meterId !== certificateIdentity.id) {
                throw new ValidationError("meterId does not match client certificate identity");
            }
            console.log(`[Oracle] Reading received: meter=${reading.meterId} device=${reading.deviceId} sequence=${reading.sequence}`);

            await withDeviceLock(certificateDeviceId, async () => {
                await assertOracleAuthorized(blockchain);
                const identity = await getDeviceIdentityByDeviceId(blockchain, certificateDeviceId);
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
                console.log(result.status === "recorded"
                    ? `[Oracle] Transaction confirmed: ${result.transactionHash}`
                    : `[Oracle] Reading already confirmed on-chain: meter=${reading.meterId} sequence=${reading.sequence}`);

                const body: ReadingResponse = {
                    success: true,
                    status: result.status,
                    transactionHash: result.transactionHash,
                    deviceId: reading.deviceId,
                    sequence: reading.sequence.toString(),
                };
                sendJson(response, result.status === "recorded" ? 201 : 200, body);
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

/**
 * Remote configuration poll over the mTLS listener: returns the firmware and report period the distributor set
 * on-chain, and records the firmware version the device declares to be running. The certificate is the identity.
 */
async function serveDeviceConfig(
    blockchain: ReturnType<typeof createBlockchain>,
    deviceId: string,
    payload: unknown,
    response: ServerResponse,
): Promise<void> {
    const { runningFirmwareVersion } = validateDeviceConfigPayload(payload);
    const meter = await getDeviceIdentityByDeviceId(blockchain, deviceId);
    if (meter.publicKey === `0x${"00".repeat(32)}`) throw new ValidationError("device is not provisioned");

    await withDeviceLock(deviceId, async () => {
        const config = await getDeviceConfig(blockchain, meter);
        const target = config.targetFirmware;
        // The device stores versions in 32 bits; anything larger cannot be a firmware it is able to install.
        const fits = (value: bigint) => value <= 0xffffffffn;
        const body: DeviceConfigResponse = {
            success: true,
            meterId: meter.id.toString(),
            targetFirmware: target && fits(target.version) && fits(target.securityVersion)
                ? { version: Number(target.version), sha256: target.firmwareHash.slice(2).toLowerCase(), securityVersion: Number(target.securityVersion) }
                : null,
            reportIntervalSeconds: fits(config.reportIntervalSeconds) ? Number(config.reportIntervalSeconds) : 0,
        };
        // Answer before waiting for a receipt: the device has a short HTTP timeout and a new image is only
        // confirmed (rollback cancelled) after this response.
        sendJson(response, 200, body);

        try {
            await assertOracleAuthorized(blockchain);
            const result = await syncRunningFirmware(blockchain, meter.id, runningFirmwareVersion);
            if (result === "recorded") {
                console.log(`[Oracle] Running firmware recorded: meter=${meter.id} version=${runningFirmwareVersion}`);
            }
        } catch (error) {
            // Best effort: the device reports the version again on the next poll.
            console.error(`[Oracle] Running firmware report failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    });
}

async function enrollDevice(
    blockchain: ReturnType<typeof createBlockchain>,
    tokenStore: EnrollmentTokenStore,
    config: OracleConfig,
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
    if (identity.publicKey !== `0x${"00".repeat(32)}` && identity.publicKey.toLowerCase() !== enrollment.publicKey.toLowerCase()) {
        throw new EnrollmentError("meter is already provisioned", 409);
    }

    verifyEnrollmentProof(enrollment);
    verifyEnrollmentCsr(enrollment);
    await assertOracleAuthorized(blockchain);
    if (identity.publicKey === `0x${"00".repeat(32)}`) {
        await provisionDevice(blockchain, enrollment.meterId, enrollment.publicKey);
    }
    storeEnrollmentCsr(config.enrollmentCsrDirectory, enrollment);
    tokenStore.consume(enrollment.enrollmentToken);
    console.log(`[Oracle] Enrollment CSR stored: meter=${enrollment.meterId} device=${enrollment.deviceId}`);
}

export function createOracleHttpServer(config: OracleConfig) {
    return createHttpServer(createOracleHandler(config, "enrollment"));
}

export function createOracleServer(config: OracleConfig) {
    // Reading requests require a trusted client certificate; enrollment uses a separate HTTPS listener below.
    return createHttpsServer({
        cert: readFileSync(config.tlsCertPath),
        key: readFileSync(config.tlsKeyPath),
        ca: readFileSync(config.tlsClientCaPath),
        requestCert: true,
        rejectUnauthorized: true,
    }, createOracleHandler(config, "readings"));
}

export function createOracleEnrollmentServer(config: OracleConfig) {
    return createHttpsServer({
        cert: readFileSync(config.tlsCertPath),
        key: readFileSync(config.tlsKeyPath),
    }, createOracleHandler(config, "enrollment"));
}

async function withDeviceLock(deviceId: string, operation: () => Promise<void>): Promise<void> {
    // Serialize identity/sequence checks and transaction submission for one device to prevent concurrent replay races.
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

function sendJson(response: ServerResponse, statusCode: number, body: ReadingResponse | DeviceConfigResponse | ErrorResponse | { success: true; deviceId: string; meterId: string; provisioned: true } | { success: false; error: string }) {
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
        console.log(`[Oracle] HTTPS mTLS readings and device config started on ${config.bindHost}:${config.port}`);
        console.log(`[Oracle] Wallet: ${blockchain.account.address}`);
        console.log(`[Oracle] EnergyRegistry: ${config.registryAddress}`);
    });
    const enrollmentServer = createOracleEnrollmentServer(config);
    enrollmentServer.listen(config.enrollmentPort, config.bindHost, () => {
        console.log(`[Oracle] HTTPS enrollment bootstrap started on ${config.bindHost}:${config.enrollmentPort}`);
    });
    return { server, enrollmentServer };
}

function getAuthenticatedDeviceId(request: IncomingMessage): string {
    if (!(request.socket instanceof TLSSocket) || !request.socket.encrypted || !request.socket.authorized) {
        throw new ValidationError("mutual TLS client certificate is required");
    }

    const peerCertificate = request.socket.getPeerCertificate();
    if (!peerCertificate.raw) throw new ValidationError("client certificate is missing");
    const certificate = new X509Certificate(peerCertificate.raw);
    const uriSans = (certificate.subjectAltName ?? "")
        .split(", ")
        .filter((entry) => entry.startsWith("URI:"))
        .map((entry) => entry.slice(4));
    if (uriSans.length !== 1 || !uriSans[0].startsWith("urn:tcc:device:")) {
        throw new ValidationError("client certificate must contain one device URI SAN");
    }

    const deviceId = uriSans[0].slice("urn:tcc:device:".length);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(deviceId)) {
        throw new ValidationError("client certificate device identity is invalid");
    }
    return deviceId;
}

if (import.meta.url === `file://${process.argv[1]}`) {
    startServer().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[Oracle] Startup failed: ${message}`);
        process.exitCode = 1;
    });
}
