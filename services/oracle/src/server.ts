import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
    assertOracleAuthorized,
    assertRegistryAvailable,
    BlockchainError,
    createBlockchain,
    loadConfig,
    recordReading,
} from "./blockchain.js";
import type { ErrorResponse, OracleConfig, ReadingResponse } from "./types.js";
import { validateReadingPayload, ValidationError } from "./validation.js";

const maxBodyBytes = 32 * 1024;

export function createOracleServer(config: OracleConfig) {
    const blockchain = createBlockchain(config);

    return createServer(async (request, response) => {
        try {
            if (request.method !== "POST" || request.url !== "/readings") {
                sendJson(response, 404, { success: false, error: "Not found" });
                return;
            }

            const payload = await readJson(request);
            const reading = validateReadingPayload(payload);
            console.log(`[Oracle] Reading received: meter=${reading.meterId} device=${reading.deviceId} sequence=${reading.sequence}`);

            await assertOracleAuthorized(blockchain);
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
        } catch (error) {
            const status = error instanceof ValidationError ? 422 : error instanceof BlockchainError ? error.statusCode : 400;
            const message = error instanceof Error ? error.message : "Unexpected request error";
            const body: ErrorResponse = { success: false, error: message };
            sendJson(response, status, body);
            console.error(`[Oracle] Request failed: ${message}`);
        }
    });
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

function sendJson(response: ServerResponse, statusCode: number, body: ReadingResponse | ErrorResponse | { success: false; error: string }) {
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
    server.listen(config.port, () => {
        console.log(`[Oracle] Server started on port ${config.port}`);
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
