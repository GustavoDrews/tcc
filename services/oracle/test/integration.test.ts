import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createWalletClient, getAddress, http, parseEventLogs, stringToHex, type Abi, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { anvil } from "viem/chains";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canonicalDigest } from "../src/canonical.js";
import { EnrollmentTokenStore } from "../src/enrollment-tokens.js";
import { canonicalEnrollment } from "../src/enrollment.js";
import { createOracleHttpServer, createOracleServer } from "../src/server.js";
import type { OracleConfig } from "../src/types.js";
import { validateEnrollmentPayload } from "../src/validation.js";

const runIntegration = process.env.ORACLE_INTEGRATION === "1";
const testSuite = runIntegration ? describe : describe.skip;
const ownerKey = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex;
const oracleKey = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex;
const rpcUrl = process.env.ORACLE_RPC_URL ?? "http://127.0.0.1:8545";
const owner = privateKeyToAccount(ownerKey);
const oracle = privateKeyToAccount(oracleKey);
const oracleClient = createWalletClient({ account: oracle, chain: anvil, transport: http(rpcUrl) });
const deviceKeys = generateKeyPairSync("ed25519");
const devicePublicKeyDer = deviceKeys.publicKey.export({ format: "der", type: "spki" });
const devicePublicKey = `0x${devicePublicKeyDer.subarray(-32).toString("hex")}`;
const enrollmentKeys = generateKeyPairSync("ed25519");
const enrollmentPublicKeyDer = enrollmentKeys.publicKey.export({ format: "der", type: "spki" });
const enrollmentPublicKey = `0x${enrollmentPublicKeyDer.subarray(-32).toString("hex")}`;
const artifactPath = new URL("../../../contracts/out/EnergyRegistry.sol/EnergyRegistry.json", import.meta.url);
const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as { abi: Abi; bytecode: { object: string } };
const publicClient = createPublicClient({ chain: anvil, transport: http(rpcUrl) });
const ownerClient = createWalletClient({ account: owner, chain: anvil, transport: http(rpcUrl) });

let registryAddress: `0x${string}`;
let server: ReturnType<typeof createOracleServer>;
let serverUrl: string;
let certificateDirectory: string;
let caCertificate: string;
let untrustedCaCertificate: string;
let tokenStorePath: string;

function postJson(url: string, payload: unknown, ca = caCertificate): Promise<{ status: number; json: <T>() => Promise<T> }> {
    return new Promise((resolve, reject) => {
        const request = httpsRequest(url, {
            method: "POST",
            ca,
            headers: { "content-type": "application/json" },
        }, (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("end", () => {
                const content = Buffer.concat(chunks).toString("utf8");
                resolve({
                    status: response.statusCode ?? 0,
                    json: async <T>() => JSON.parse(content) as T,
                });
            });
        });
        request.on("error", reject);
        request.end(JSON.stringify(payload));
    });
}

function postPlainJson(url: string, payload: unknown): Promise<{ status: number }> {
    return new Promise((resolve, reject) => {
        const request = httpRequest(url, { method: "POST", headers: { "content-type": "application/json" } }, (response) => {
            response.resume();
            response.on("end", () => resolve({ status: response.statusCode ?? 0 }));
        });
        request.on("error", reject);
        request.end(JSON.stringify(payload));
    });
}

function generateTestCertificates(): { caPath: string; serverCertPath: string; serverKeyPath: string } {
    certificateDirectory = mkdtempSync(join(tmpdir(), "oracle-tls-"));
    const caKeyPath = join(certificateDirectory, "ca.key");
    const caPath = join(certificateDirectory, "ca.crt");
    const untrustedCaPath = join(certificateDirectory, "untrusted-ca.crt");
    const serverKeyPath = join(certificateDirectory, "server.key");
    const serverCsrPath = join(certificateDirectory, "server.csr");
    const serverCertPath = join(certificateDirectory, "server.crt");
    const extensionsPath = join(certificateDirectory, "server.ext");

    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", caKeyPath, "-out", caPath, "-subj", "/CN=Oracle integration CA", "-days", "1"], { stdio: "ignore" });
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(certificateDirectory, "untrusted-ca.key"), "-out", untrustedCaPath, "-subj", "/CN=Untrusted integration CA", "-days", "1"], { stdio: "ignore" });
    execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", serverKeyPath, "-out", serverCsrPath, "-subj", "/CN=127.0.0.1"], { stdio: "ignore" });
    writeFileSync(extensionsPath, "subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n");
    execFileSync("openssl", ["x509", "-req", "-in", serverCsrPath, "-CA", caPath, "-CAkey", caKeyPath, "-CAcreateserial", "-out", serverCertPath, "-days", "1", "-sha256", "-extfile", extensionsPath], { stdio: "ignore" });
    caCertificate = readFileSync(caPath, "utf8");
    untrustedCaCertificate = readFileSync(untrustedCaPath, "utf8");
    return { caPath, serverCertPath, serverKeyPath };
}

function signedPayload<T extends Record<string, unknown>>(payload: T, keys = deviceKeys): T & { signature: string } {
    const signatureInput = {
        ...payload,
        meterId: BigInt(String(payload.meterId)),
        sequence: BigInt(String(payload.sequence)),
        timestamp: BigInt(String(payload.timestamp)),
        voltageMv: BigInt(String(payload.voltageMv)),
        currentMa: BigInt(String(payload.currentMa)),
        activePowerMw: BigInt(String(payload.activePowerMw)),
        energyWh: BigInt(String(payload.energyWh)),
        powerFactor: Number(payload.powerFactor),
        tamperDetected: Boolean(payload.tamperDetected),
        deviceId: String(payload.deviceId),
    };
    const signature = sign(null, canonicalDigest(signatureInput), keys.privateKey);
    return { ...payload, signature: `0x${signature.toString("hex")}` };
}

function signedEnrollment(payload: { meterId: number; deviceId: string; publicKey: string; enrollmentToken: string }, keys = enrollmentKeys) {
    const enrollment = validateEnrollmentPayload({ ...payload, proof: `0x${"00".repeat(64)}` });
    const digest = createHash("sha256").update(canonicalEnrollment(enrollment), "utf8").digest();
    return { ...payload, proof: `0x${sign(null, digest, keys.privateKey).toString("hex")}` };
}

async function writeAndWait(request: Parameters<typeof ownerClient.writeContract>[0]) {
    const hash = await ownerClient.writeContract(request);
    return publicClient.waitForTransactionReceipt({ hash });
}

testSuite("Oracle Anvil integration", () => {
    beforeAll(async () => {
        const certificates = generateTestCertificates();
        const deploymentHash = await ownerClient.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode.object as Hex });
        const deployment = await publicClient.waitForTransactionReceipt({ hash: deploymentHash });
        if (!deployment.contractAddress) throw new Error("EnergyRegistry deployment returned no address");
        registryAddress = deployment.contractAddress;

        const abi = artifact.abi;
        const meterId = 1n;
        await writeAndWait({ address: registryAddress, abi, functionName: "authorizeOracle", args: [oracle.address] });
        await writeAndWait({ address: registryAddress, abi, functionName: "registerMeter", args: [stringToHex("ESP-001", { size: 32 }), stringToHex("identity-001", { size: 32 })] });
        await writeAndWait({ address: registryAddress, abi, functionName: "registerFirmware", args: [1n, stringToHex("firmware-1", { size: 32 }), 1n] });
        await writeAndWait({ address: registryAddress, abi, functionName: "authorizeFirmware", args: [1n] });
        await writeAndWait({ address: registryAddress, abi, functionName: "setMeterFirmware", args: [meterId, 1n] });
        const provisionHash = await oracleClient.writeContract({
            address: registryAddress,
            abi,
            functionName: "provisionDevice",
            args: [meterId, devicePublicKey as Hex],
        });
        await publicClient.waitForTransactionReceipt({ hash: provisionHash });
        await writeAndWait({ address: registryAddress, abi, functionName: "registerMeter", args: [stringToHex("ESP-002", { size: 32 }), stringToHex("identity-002", { size: 32 })] });
        await writeAndWait({ address: registryAddress, abi, functionName: "setMeterFirmware", args: [2n, 1n] });
        await writeAndWait({ address: registryAddress, abi, functionName: "deactivateMeter", args: [2n] });
        await writeAndWait({ address: registryAddress, abi, functionName: "registerMeter", args: [stringToHex("ESP-003", { size: 32 }), stringToHex("identity-003", { size: 32 })] });
        await writeAndWait({ address: registryAddress, abi, functionName: "setMeterFirmware", args: [3n, 1n] });

        tokenStorePath = join(certificateDirectory, "enrollment-tokens.json");
        const config: OracleConfig = {
            rpcUrl,
            privateKey: oracleKey,
            registryAddress: getAddress(registryAddress),
            port: 0,
            bindHost: "127.0.0.1",
            tlsCertPath: certificates.serverCertPath,
            tlsKeyPath: certificates.serverKeyPath,
            enrollmentTokenPath: tokenStorePath,
            enrollmentTokenTtlSeconds: 60,
        };
        server = createOracleServer(config);
        await new Promise<void>((resolve) => server.listen(0, resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Oracle server did not expose a port");
        serverUrl = `https://127.0.0.1:${address.port}`;
    });

    it("enrolls over HTTPS once and rejects token reuse and key replacement", async () => {
        const tokenStore = new EnrollmentTokenStore(tokenStorePath);
        const expiredToken = tokenStore.create(3n, 1, Date.now() - 2000);
        const expiredResponse = await postJson(`${serverUrl}/enrollment`, signedEnrollment({
            meterId: 3,
            deviceId: "ESP-003",
            publicKey: enrollmentPublicKey,
            enrollmentToken: expiredToken,
        }));
        expect(expiredResponse.status).toBe(401);

        const token = tokenStore.create(3n, 60);
        const payload = signedEnrollment({
            meterId: 3,
            deviceId: "ESP-003",
            publicKey: enrollmentPublicKey,
            enrollmentToken: token,
        });
        const response = await postJson(`${serverUrl}/enrollment`, payload);
        expect(response.status).toBe(201);

        const identity = await publicClient.readContract({
            address: registryAddress,
            abi: artifact.abi,
            functionName: "getMeter",
            args: [3n],
        }) as { deviceId: Hex; publicKey: Hex; active: boolean };
        expect(identity.deviceId).toBe(stringToHex("ESP-003", { size: 32 }));
        expect(identity.publicKey).toBe(enrollmentPublicKey);
        expect(identity.active).toBe(true);

        const block = await publicClient.getBlock();
        const reading = signedPayload({
            meterId: 3,
            deviceId: "ESP-003",
            sequence: 1,
            timestamp: Number(block.timestamp) + 1,
            voltageMv: 220000,
            currentMa: 1000,
            activePowerMw: 220000000,
            energyWh: 1,
            powerFactor: 1000,
            tamperDetected: false,
        }, enrollmentKeys);
        expect((await postJson(`${serverUrl}/readings`, reading)).status).toBe(201);

        expect((await postJson(`${serverUrl}/enrollment`, payload)).status).toBe(401);

        const anotherKeys = generateKeyPairSync("ed25519");
        const anotherPublicKeyDer = anotherKeys.publicKey.export({ format: "der", type: "spki" });
        const anotherPublicKey = `0x${anotherPublicKeyDer.subarray(-32).toString("hex")}`;
        const replacementToken = tokenStore.create(3n, 60);
        const replacement = signedEnrollment({
            meterId: 3,
            deviceId: "ESP-003",
            publicKey: anotherPublicKey,
            enrollmentToken: replacementToken,
        }, anotherKeys);
        expect((await postJson(`${serverUrl}/enrollment`, replacement)).status).toBe(409);
    });

    it("rejects a meter mismatch, inactive meter, and unknown meter during enrollment", async () => {
        const tokenStore = new EnrollmentTokenStore(tokenStorePath);
        const mismatchToken = tokenStore.create(3n, 60);
        const mismatch = signedEnrollment({
            meterId: 3,
            deviceId: "ESP-OTHER",
            publicKey: enrollmentPublicKey,
            enrollmentToken: mismatchToken,
        });
        expect((await postJson(`${serverUrl}/enrollment`, mismatch)).status).toBe(422);

        const inactiveToken = tokenStore.create(2n, 60);
        const inactive = signedEnrollment({
            meterId: 2,
            deviceId: "ESP-002",
            publicKey: enrollmentPublicKey,
            enrollmentToken: inactiveToken,
        });
        expect((await postJson(`${serverUrl}/enrollment`, inactive)).status).toBe(422);

        const unknownToken = tokenStore.create(999n, 60);
        const unknown = signedEnrollment({
            meterId: 999,
            deviceId: "ESP-999",
            publicKey: enrollmentPublicKey,
            enrollmentToken: unknownToken,
        });
        expect((await postJson(`${serverUrl}/enrollment`, unknown)).status).toBe(422);
    });

    it("rejects enrollment over plain HTTP", async () => {
        const httpServer = createOracleHttpServer({
            rpcUrl,
            privateKey: oracleKey,
            registryAddress: getAddress(registryAddress),
            port: 0,
            bindHost: "127.0.0.1",
            tlsCertPath: "unused",
            tlsKeyPath: "unused",
            enrollmentTokenPath: tokenStorePath,
            enrollmentTokenTtlSeconds: 60,
        });
        await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
        const address = httpServer.address();
        if (!address || typeof address === "string") throw new Error("HTTP server did not expose a port");
        const tokenStore = new EnrollmentTokenStore(tokenStorePath);
        const token = tokenStore.create(3n, 60);
        const payload = signedEnrollment({
            meterId: 3,
            deviceId: "ESP-003",
            publicKey: enrollmentPublicKey,
            enrollmentToken: token,
        });

        try {
            const response = await postPlainJson(`http://127.0.0.1:${address.port}/enrollment`, payload);
            expect(response.status).toBe(400);
            expect(tokenStore.find(token)).toBeDefined();
        } finally {
            await new Promise<void>((resolve, reject) => httpServer.close((error) => error ? reject(error) : resolve()));
        }
    });

    afterAll(async () => {
        if (!server) return;
        await new Promise<void>((resolve, reject) => server?.close((error) => (error ? reject(error) : resolve())));
        if (certificateDirectory) rmSync(certificateDirectory, { recursive: true, force: true });
    });

    it("publishes normal reading and persists tamper=false on-chain", async () => {
        const block = await publicClient.getBlock();
        const payload = signedPayload({
            meterId: 1,
            deviceId: "ESP-001",
            sequence: 1,
            timestamp: Number(block.timestamp) + 1,
            voltageMv: 220400,
            currentMa: 2310,
            activePowerMw: 498200000,
            energyWh: 15432,
            powerFactor: 979,
            tamperDetected: false,
        });

        const response = await postJson(`${serverUrl}/readings`, payload);
        const body = await response.json<{ success: boolean; transactionHash?: string; error?: string }>();
        expect(response.status).toBe(201);
        expect(body.success).toBe(true);
        expect(body.transactionHash).toMatch(/^0x[0-9a-fA-F]{64}$/);

        const receipt = await publicClient.getTransactionReceipt({ hash: body.transactionHash as Hex });
        const events = parseEventLogs({ abi: artifact.abi, logs: receipt.logs, eventName: "ReadingRecorded" });
        expect(events).toHaveLength(1);
        expect((events[0] as { args: { sequence: bigint } }).args.sequence).toBe(1n);

        const reading = await publicClient.readContract({
            address: registryAddress,
            abi: artifact.abi,
            functionName: "getLatestReading",
            args: [1n],
        }) as { timestamp: bigint; voltageMv: bigint; currentMa: bigint; activePowerMw: bigint; energyWh: bigint; powerFactor: number; sequence: bigint; tamperDetected: boolean; dataHash: Hex };
        expect(reading.timestamp).toBe(BigInt(payload.timestamp));
        expect(reading.voltageMv).toBe(220400n);
        expect(reading.currentMa).toBe(2310n);
        expect(reading.activePowerMw).toBe(498200000n);
        expect(reading.energyWh).toBe(15432n);
        expect(reading.powerFactor).toBe(979);
        expect(reading.sequence).toBe(1n);
        expect(reading.tamperDetected).toBe(false);
        const expectedHash = await publicClient.readContract({
            address: registryAddress,
            abi: artifact.abi,
            functionName: "computeDataHash",
            args: [1n, BigInt(payload.timestamp), 220400n, 2310n, 498200000n, 15432n, 979, 1n, false],
        });
        expect(reading.dataHash).toBe(expectedHash);
    });

    it("rejects a client that does not trust the Oracle CA", async () => {
        await expect(postJson(`${serverUrl}/readings`, { probe: true }, untrustedCaCertificate)).rejects.toThrow();
    });

    it("publishes tamper detection and records both tamper events", async () => {
        const block = await publicClient.getBlock();
        const payload = signedPayload({
            meterId: 1,
            deviceId: "ESP-001",
            sequence: 2,
            timestamp: Number(block.timestamp) + 2,
            voltageMv: 220400,
            currentMa: 2310,
            activePowerMw: 498200000,
            energyWh: 15432,
            powerFactor: 979,
            tamperDetected: true,
        });

        const response = await postJson(`${serverUrl}/readings`, payload);
        const body = await response.json<{ success: boolean; transactionHash?: string }>();
        expect(response.status).toBe(201);
        expect(body.success).toBe(true);

        const receipt = await publicClient.getTransactionReceipt({ hash: body.transactionHash as Hex });
        const readingEvents = parseEventLogs({ abi: artifact.abi, logs: receipt.logs, eventName: "ReadingRecorded" });
        const tamperEvents = parseEventLogs({ abi: artifact.abi, logs: receipt.logs, eventName: "TamperDetected" });
        expect(readingEvents).toHaveLength(1);
        expect((readingEvents[0] as { args: { tamperDetected: boolean } }).args.tamperDetected).toBe(true);
        expect(tamperEvents).toHaveLength(1);

        const reading = await publicClient.readContract({
            address: registryAddress,
            abi: artifact.abi,
            functionName: "getLatestReading",
            args: [1n],
        }) as { sequence: bigint; tamperDetected: boolean };
        expect(reading.sequence).toBe(2n);
        expect(reading.tamperDetected).toBe(true);
    });

    it("rejects return to normal after tamper is latched", async () => {
        const block = await publicClient.getBlock();
        const payload = signedPayload({
            meterId: 1,
            deviceId: "ESP-001",
            sequence: 3,
            timestamp: Number(block.timestamp) + 3,
            voltageMv: 220400,
            currentMa: 2310,
            activePowerMw: 498200000,
            energyWh: 15432,
            powerFactor: 979,
            tamperDetected: false,
        });

        const response = await postJson(`${serverUrl}/readings`, payload);
        expect(response.status).toBe(502);

        const reading = await publicClient.readContract({
            address: registryAddress,
            abi: artifact.abi,
            functionName: "getLatestReading",
            args: [1n],
        }) as { sequence: bigint; tamperDetected: boolean };
        expect(reading.sequence).toBe(2n);
        expect(reading.tamperDetected).toBe(true);
    });

    it("rejects unknown meters before sending a transaction", async () => {
        const response = await postJson(`${serverUrl}/readings`, signedPayload({ meterId: 999, deviceId: "ESP-001", sequence: 2, timestamp: 2, voltageMv: 1, currentMa: 1, activePowerMw: 1, energyWh: 1, powerFactor: 1, tamperDetected: false }));
        expect(response.status).toBe(422);
    });

    it("rejects inactive meters before sending a transaction", async () => {
        const block = await publicClient.getBlock();
        const response = await postJson(`${serverUrl}/readings`, signedPayload({ meterId: 2, deviceId: "ESP-002", sequence: 1, timestamp: Number(block.timestamp), voltageMv: 1, currentMa: 1, activePowerMw: 1, energyWh: 1, powerFactor: 1, tamperDetected: false }));
        expect(response.status).toBe(422);
    });

    it("returns blockchain error for a non-increasing sequence", async () => {
        const block = await publicClient.getBlock();
        const response = await postJson(`${serverUrl}/readings`, signedPayload({ meterId: 1, deviceId: "ESP-001", sequence: 1, timestamp: Number(block.timestamp), voltageMv: 1, currentMa: 1, activePowerMw: 1, energyWh: 1, powerFactor: 1, tamperDetected: true }));
        expect(response.status).toBe(409);
    });

    it("returns authorization error after Oracle is revoked", async () => {
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "revokeOracle", args: [oracle.address] });
        const block = await publicClient.getBlock();
        const response = await postJson(`${serverUrl}/readings`, signedPayload({ meterId: 1, deviceId: "ESP-001", sequence: 2, timestamp: Number(block.timestamp), voltageMv: 1, currentMa: 1, activePowerMw: 1, energyWh: 1, powerFactor: 1, tamperDetected: true }));
        expect(response.status).toBe(502);
    });
});
