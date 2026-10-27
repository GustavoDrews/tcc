import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createTestClient, createWalletClient, getAddress, http, parseEventLogs, stringToHex, type Abi, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { anvil } from "viem/chains";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canonicalDigest } from "../src/canonical.js";
import { EnrollmentTokenStore } from "../src/enrollment-tokens.js";
import { canonicalEnrollment } from "../src/enrollment.js";
import { createOracleEnrollmentServer, createOracleHttpServer, createOracleServer } from "../src/server.js";
import type { OracleConfig } from "../src/types.js";
import { validateEnrollmentPayload } from "../src/validation.js";

const ownerKey = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex;
const oracleKey = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex;
const rpcUrl = process.env.ORACLE_RPC_URL ?? "http://127.0.0.1:8545";
const owner = privateKeyToAccount(ownerKey);
const oracle = privateKeyToAccount(oracleKey);
const oracleClient = createWalletClient({ account: oracle, chain: anvil, transport: http(rpcUrl), pollingInterval: 250 });
const deviceKeys = generateKeyPairSync("ed25519");
const devicePublicKeyDer = deviceKeys.publicKey.export({ format: "der", type: "spki" });
const devicePublicKey = `0x${devicePublicKeyDer.subarray(-32).toString("hex")}`;
const enrollmentKeys = generateKeyPairSync("ed25519");
const enrollmentPublicKeyDer = enrollmentKeys.publicKey.export({ format: "der", type: "spki" });
const enrollmentPublicKey = `0x${enrollmentPublicKeyDer.subarray(-32).toString("hex")}`;
const artifactPath = new URL("../../../contracts/out/EnergyRegistry.sol/EnergyRegistry.json", import.meta.url);
const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as { abi: Abi; bytecode: { object: string } };
const publicClient = createPublicClient({ chain: anvil, transport: http(rpcUrl), pollingInterval: 250 });
const ownerClient = createWalletClient({ account: owner, chain: anvil, transport: http(rpcUrl), pollingInterval: 250 });
const testClient = createTestClient({ chain: anvil, mode: "anvil", transport: http(rpcUrl) });
const periodicKeys = generateKeyPairSync("ed25519");
const periodicPublicKey = `0x${periodicKeys.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex")}` as Hex;
const periodicDeviceId = "ESP-004";
const customerAddress = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

let registryAddress: `0x${string}`;
let oracleConfig: OracleConfig;
let periodicMeterId: bigint;
const periodicPayloads: ReturnType<typeof periodicPayload>[] = [];
let server: ReturnType<typeof createOracleServer>;
let enrollmentServer: ReturnType<typeof createOracleEnrollmentServer>;
let serverUrl: string;
let enrollmentUrl: string;
let certificateDirectory: string;
let caCertificate: string;
let clientCaCertificate: string;
let untrustedCaCertificate: string;
let clientCertificates: Map<string, { cert: string; key: string }>;
let enrollmentCsrs: Map<string, string>;
let tokenStorePath: string;

function postJson(
    url: string,
    payload: unknown,
    ca = caCertificate,
    client?: { cert: string; key: string },
): Promise<{ status: number; json: <T>() => Promise<T> }> {
    return new Promise((resolve, reject) => {
        const request = httpsRequest(url, {
            method: "POST",
            ca,
            cert: client?.cert,
            key: client?.key,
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

function postReading(url: string, payload: unknown, deviceId = "ESP-001") {
    const client = clientCertificates.get(deviceId);
    if (!client) throw new Error(`Missing integration certificate for ${deviceId}`);
    return postJson(url, payload, caCertificate, client);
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

function generateTestCertificates(): {
    caPath: string;
    clientCaPath: string;
    serverCertPath: string;
    serverKeyPath: string;
} {
    certificateDirectory = mkdtempSync(join(tmpdir(), "oracle-tls-"));
    const caKeyPath = join(certificateDirectory, "ca.key");
    const caPath = join(certificateDirectory, "ca.crt");
    const clientCaKeyPath = join(certificateDirectory, "client-ca.key");
    const clientCaPath = join(certificateDirectory, "client-ca.crt");
    const untrustedCaPath = join(certificateDirectory, "untrusted-ca.crt");
    const serverKeyPath = join(certificateDirectory, "server.key");
    const serverCsrPath = join(certificateDirectory, "server.csr");
    const serverCertPath = join(certificateDirectory, "server.crt");
    const extensionsPath = join(certificateDirectory, "server.ext");

    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", caKeyPath, "-out", caPath, "-subj", "/CN=Oracle integration CA", "-days", "1"], { stdio: "ignore" });
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(certificateDirectory, "untrusted-ca.key"), "-out", untrustedCaPath, "-subj", "/CN=Untrusted integration CA", "-days", "1"], { stdio: "ignore" });
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", clientCaKeyPath, "-out", clientCaPath, "-subj", "/CN=Oracle integration Client CA", "-days", "1", "-addext", "basicConstraints=critical,CA:TRUE,pathlen:1", "-addext", "keyUsage=critical,keyCertSign,cRLSign"], { stdio: "ignore" });
    execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", serverKeyPath, "-out", serverCsrPath, "-subj", "/CN=127.0.0.1"], { stdio: "ignore" });
    writeFileSync(extensionsPath, "subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n");
    execFileSync("openssl", ["x509", "-req", "-in", serverCsrPath, "-CA", caPath, "-CAkey", caKeyPath, "-CAcreateserial", "-out", serverCertPath, "-days", "1", "-sha256", "-extfile", extensionsPath], { stdio: "ignore" });
    caCertificate = readFileSync(caPath, "utf8");
    clientCaCertificate = readFileSync(clientCaPath, "utf8");
    untrustedCaCertificate = readFileSync(untrustedCaPath, "utf8");

    clientCertificates = new Map();
    enrollmentCsrs = new Map();
    for (const deviceId of ["ESP-001", "ESP-002", "ESP-003", periodicDeviceId, "ESP-999", "bad:value"]) {
        clientCertificates.set(deviceId, issueClientCertificate(deviceId, clientCaPath, clientCaKeyPath));
    }
    clientCertificates.set("wrong-ca", issueClientCertificate("ESP-001", untrustedCaPath, join(certificateDirectory, "untrusted-ca.key")));
    clientCertificates.set("expired", issueClientCertificate("ESP-001", clientCaPath, clientCaKeyPath, 0));
    for (const deviceId of ["ESP-003", "ESP-OTHER", "ESP-999"]) enrollmentCsr(deviceId);
    return { caPath, clientCaPath, serverCertPath, serverKeyPath };
}

function issueClientCertificate(deviceId: string, caPath: string, caKeyPath: string, days = 1) {
    const stem = `client-${deviceId.replace(/[^A-Za-z0-9]/g, "_")}-${days}-${Math.random().toString(16).slice(2)}`;
    const keyPath = join(certificateDirectory, `${stem}.key`);
    const csrPath = join(certificateDirectory, `${stem}.csr`);
    const certPath = join(certificateDirectory, `${stem}.crt`);
    const extensionPath = join(certificateDirectory, `${stem}.ext`);
    const subjectAltName = `URI:urn:tcc:device:${deviceId}`;
    writeFileSync(extensionPath, `subjectAltName=${subjectAltName}\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n`);
    execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", csrPath, "-subj", `/CN=${deviceId.replaceAll(":", "_")}`], { stdio: "ignore" });
    execFileSync("openssl", ["x509", "-req", "-in", csrPath, "-CA", caPath, "-CAkey", caKeyPath, "-CAcreateserial", "-out", certPath, "-days", String(days), "-sha256", "-extfile", extensionPath], { stdio: "ignore" });
    return { cert: readFileSync(certPath, "utf8"), key: readFileSync(keyPath, "utf8") };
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

function enrollmentCsr(deviceId: string): string {
    const cached = enrollmentCsrs.get(deviceId);
    if (cached) return cached;
    const stem = `enrollment-${deviceId.replace(/[^A-Za-z0-9]/g, "_")}`;
    const keyPath = join(certificateDirectory, `${stem}.key`);
    const csrPath = join(certificateDirectory, `${stem}.csr`);
    execFileSync("openssl", [
        "req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
        "-keyout", keyPath, "-out", csrPath, "-subj", `/CN=${deviceId.replaceAll(":", "_")}`,
        "-addext", `subjectAltName=URI:urn:tcc:device:${deviceId}`,
    ], { stdio: "ignore" });
    const csr = readFileSync(csrPath, "utf8");
    enrollmentCsrs.set(deviceId, csr);
    return csr;
}

function signedEnrollment(
    payload: { meterId: number; deviceId: string; publicKey: string; enrollmentToken: string; tlsCsr?: string },
    keys = enrollmentKeys,
) {
    const completePayload = { ...payload, tlsCsr: payload.tlsCsr ?? enrollmentCsr(payload.deviceId) };
    const enrollment = validateEnrollmentPayload({ ...completePayload, proof: `0x${"00".repeat(64)}` });
    const digest = createHash("sha256").update(canonicalEnrollment(enrollment), "utf8").digest();
    return { ...completePayload, proof: `0x${sign(null, digest, keys.privateKey).toString("hex")}` };
}

async function writeAndWait(request: Parameters<typeof ownerClient.writeContract>[0]) {
    const hash = await ownerClient.writeContract(request);
    return publicClient.waitForTransactionReceipt({ hash });
}

function periodicPayload(sequence: number, timestamp: number, energyWh: number, tamperDetected = false) {
    return signedPayload({
        meterId: Number(periodicMeterId),
        deviceId: periodicDeviceId,
        sequence,
        timestamp,
        voltageMv: 220000,
        currentMa: 1000,
        activePowerMw: 220000000,
        energyWh,
        powerFactor: 1000,
        tamperDetected,
    }, periodicKeys);
}

async function chainTimestamp(): Promise<number> {
    return Number((await publicClient.getBlock()).timestamp);
}

async function advanceDays(days: number) {
    await testClient.increaseTime({ seconds: days * 86_400 });
    await testClient.mine({ blocks: 1 });
}

function oracleNonce(blockTag: "latest" | "pending" = "pending") {
    return publicClient.getTransactionCount({ address: oracle.address, blockTag });
}

async function readContract<T>(functionName: string, args: readonly unknown[]): Promise<T> {
    return await publicClient.readContract({ address: registryAddress, abi: artifact.abi, functionName, args }) as T;
}

async function periodicSummaries() {
    const events = await publicClient.getContractEvents({
        address: registryAddress,
        abi: artifact.abi,
        eventName: "EnergySummaryRecorded",
        args: { meterId: periodicMeterId },
        fromBlock: 0n,
    });
    return events.map((event) => (event as unknown as {
        args: { sequence: bigint; previousEnergyWh: bigint; energyWh: bigint; consumptionWh: bigint; tamperDetected: boolean };
    }).args);
}

type ReadingBody = { success: boolean; status?: string; transactionHash?: string | null; error?: string };

describe("Oracle Anvil integration", () => {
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
        await writeAndWait({ address: registryAddress, abi, functionName: "registerFirmware", args: [1n, stringToHex("firmware-1", { size: 32 }), 1n, "Notas de teste"] });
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
        await writeAndWait({ address: registryAddress, abi, functionName: "registerMeter", args: [stringToHex(periodicDeviceId, { size: 32 }), stringToHex("identity-004", { size: 32 })] });
        periodicMeterId = await publicClient.readContract({
            address: registryAddress,
            abi,
            functionName: "meterForDeviceId",
            args: [stringToHex(periodicDeviceId, { size: 32 })],
        }) as bigint;
        await writeAndWait({ address: registryAddress, abi, functionName: "setMeterFirmware", args: [periodicMeterId, 1n] });
        const periodicProvisionHash = await oracleClient.writeContract({
            address: registryAddress,
            abi,
            functionName: "provisionDevice",
            args: [periodicMeterId, periodicPublicKey],
        });
        await publicClient.waitForTransactionReceipt({ hash: periodicProvisionHash });

        tokenStorePath = join(certificateDirectory, "enrollment-tokens.json");
        const config: OracleConfig = {
            rpcUrl,
            privateKey: oracleKey,
            registryAddress: getAddress(registryAddress),
            port: 0,
            enrollmentPort: 0,
            bindHost: "127.0.0.1",
            tlsCertPath: certificates.serverCertPath,
            tlsKeyPath: certificates.serverKeyPath,
            tlsClientCaPath: certificates.clientCaPath,
            enrollmentCsrDirectory: join(certificateDirectory, "client-csrs"),
            enrollmentTokenPath: tokenStorePath,
            enrollmentTokenTtlSeconds: 60,
            transactionTimeoutMs: 5000,
        };
        oracleConfig = config;
        server = createOracleServer(config);
        enrollmentServer = createOracleEnrollmentServer(config);
        await new Promise<void>((resolve) => server.listen(0, resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Oracle server did not expose a port");
        serverUrl = `https://127.0.0.1:${address.port}`;
        await new Promise<void>((resolve) => enrollmentServer.listen(0, resolve));
        const enrollmentAddress = enrollmentServer.address();
        if (!enrollmentAddress || typeof enrollmentAddress === "string") throw new Error("Oracle enrollment server did not expose a port");
        enrollmentUrl = `https://127.0.0.1:${enrollmentAddress.port}`;
    });

    it("enrolls over HTTPS once and rejects token reuse and key replacement", async () => {
        const tokenStore = new EnrollmentTokenStore(tokenStorePath);
        const expiredToken = tokenStore.create(3n, 1, Date.now() - 2000);
        const expiredResponse = await postJson(`${enrollmentUrl}/enrollment`, signedEnrollment({
            meterId: 3,
            deviceId: "ESP-003",
            publicKey: enrollmentPublicKey,
            enrollmentToken: expiredToken,
        }));
        expect(expiredResponse.status).toBe(401);

        const mismatchedCsrToken = tokenStore.create(3n, 60);
        const mismatchedCsr = signedEnrollment({
            meterId: 3,
            deviceId: "ESP-003",
            publicKey: enrollmentPublicKey,
            enrollmentToken: mismatchedCsrToken,
            tlsCsr: enrollmentCsr("ESP-999"),
        });
        expect((await postJson(`${enrollmentUrl}/enrollment`, mismatchedCsr)).status).toBe(422);

        const token = tokenStore.create(3n, 60);
        const payload = signedEnrollment({
            meterId: 3,
            deviceId: "ESP-003",
            publicKey: enrollmentPublicKey,
            enrollmentToken: token,
        });
        const response = await postJson(`${enrollmentUrl}/enrollment`, payload);
        expect(response.status).toBe(201);
        expect(readFileSync(join(certificateDirectory, "client-csrs", "meter-3.csr"), "utf8")).toBe(payload.tlsCsr);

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
        expect((await postReading(`${serverUrl}/readings`, reading, "ESP-003")).status).toBe(201);

        expect((await postJson(`${enrollmentUrl}/enrollment`, payload)).status).toBe(401);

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
        expect((await postJson(`${enrollmentUrl}/enrollment`, replacement)).status).toBe(409);

        const tlsOnlyToken = tokenStore.create(3n, 60);
        const tlsOnlyEnrollment = signedEnrollment({
            meterId: 3,
            deviceId: "ESP-003",
            publicKey: enrollmentPublicKey,
            enrollmentToken: tlsOnlyToken,
        });
        expect((await postJson(`${enrollmentUrl}/enrollment`, tlsOnlyEnrollment)).status).toBe(201);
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
        expect((await postJson(`${enrollmentUrl}/enrollment`, mismatch)).status).toBe(422);

        const inactiveToken = tokenStore.create(2n, 60);
        const inactive = signedEnrollment({
            meterId: 2,
            deviceId: "ESP-002",
            publicKey: enrollmentPublicKey,
            enrollmentToken: inactiveToken,
        });
        expect((await postJson(`${enrollmentUrl}/enrollment`, inactive)).status).toBe(422);

        const unknownToken = tokenStore.create(999n, 60);
        const unknown = signedEnrollment({
            meterId: 999,
            deviceId: "ESP-999",
            publicKey: enrollmentPublicKey,
            enrollmentToken: unknownToken,
        });
        expect((await postJson(`${enrollmentUrl}/enrollment`, unknown)).status).toBe(422);
    });

    it("rejects enrollment of a deviceId the reading listener could never authenticate (B6)", async () => {
        // "-ESP-001" cabe em bytes32 e gera um CSR válido, mas o URI SAN não passaria no listener de leituras.
        const deviceId = "-ESP-001";
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "registerMeter", args: [stringToHex(deviceId, { size: 32 }), stringToHex("identity-b6", { size: 32 })] });
        const meterId = await readContract<bigint>("meterForDeviceId", [stringToHex(deviceId, { size: 32 })]);
        const tokenStore = new EnrollmentTokenStore(tokenStorePath);
        const token = tokenStore.create(meterId, 60);
        const keys = generateKeyPairSync("ed25519");
        const publicKey = `0x${keys.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex")}`;
        const tlsCsr = enrollmentCsr(deviceId);
        // Prova assinada sem passar pela validação (que agora recusa o ID antes de montar o texto canônico).
        const digest = createHash("sha256")
            .update(canonicalEnrollment({ meterId, deviceId, publicKey: publicKey as Hex, enrollmentToken: token, tlsCsr }), "utf8")
            .digest();
        const request = { meterId: Number(meterId), deviceId, publicKey, enrollmentToken: token, tlsCsr, proof: `0x${sign(null, digest, keys.privateKey).toString("hex")}` };

        const nonceBefore = await oracleNonce();
        expect((await postJson(`${enrollmentUrl}/enrollment`, request)).status).toBe(422);
        expect(await oracleNonce()).toBe(nonceBefore);
        const meter = await readContract<{ publicKey: Hex }>("getMeter", [meterId]);
        expect(meter.publicKey).toBe(`0x${"00".repeat(32)}`);
        // Recusado antes de consultar o token: ele continua válido.
        expect(tokenStore.find(token)).toBeDefined();

        for (const invalid of ["", "A".repeat(33)]) {
            const response = await postJson(`${enrollmentUrl}/enrollment`, { ...request, deviceId: invalid });
            expect(response.status).toBe(422);
        }
        expect(await oracleNonce()).toBe(nonceBefore);
    });

    it("rejects enrollment over plain HTTP", async () => {
        const httpServer = createOracleHttpServer({
            rpcUrl,
            privateKey: oracleKey,
            registryAddress: getAddress(registryAddress),
            port: 0,
            enrollmentPort: 0,
            bindHost: "127.0.0.1",
            tlsCertPath: "unused",
            tlsKeyPath: "unused",
            tlsClientCaPath: "unused",
            enrollmentCsrDirectory: "unused",
            enrollmentTokenPath: tokenStorePath,
            enrollmentTokenTtlSeconds: 60,
            transactionTimeoutMs: 5000,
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
        if (server) await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
        if (enrollmentServer) await new Promise<void>((resolve, reject) => enrollmentServer.close((error) => (error ? reject(error) : resolve())));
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

        const response = await postReading(`${serverUrl}/readings`, payload);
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
        await expect(postJson(`${serverUrl}/readings`, { probe: true }, untrustedCaCertificate, clientCertificates.get("ESP-001"))).rejects.toThrow();
    });

    it("rejects missing, untrusted, expired, unknown, and malformed client identities during TLS", async () => {
        await expect(postJson(`${serverUrl}/readings`, { probe: true })).rejects.toThrow();
        await expect(postJson(`${serverUrl}/readings`, { probe: true }, caCertificate, clientCertificates.get("wrong-ca"))).rejects.toThrow();
        await expect(postJson(`${serverUrl}/readings`, { probe: true }, caCertificate, clientCertificates.get("expired"))).rejects.toThrow();

        const unknown = await postJson(`${serverUrl}/readings`, { probe: true }, caCertificate, clientCertificates.get("ESP-999"));
        expect(unknown.status).toBe(422);
        expect((await unknown.json<{ error: string }>()).error).toContain("not registered");
        const malformed = await postJson(`${serverUrl}/readings`, { probe: true }, caCertificate, clientCertificates.get("bad:value"));
        expect(malformed.status).toBe(422);
    });

    it("binds certificate identity to payload and still requires Ed25519", async () => {
        const block = await publicClient.getBlock();
        const mismatchedDevicePayload = signedPayload({
            meterId: 2,
            deviceId: "ESP-002",
            sequence: 1,
            timestamp: Number(block.timestamp),
            voltageMv: 1,
            currentMa: 1,
            activePowerMw: 1,
            energyWh: 1,
            powerFactor: 1,
            tamperDetected: false,
        });
        const mismatch = await postReading(`${serverUrl}/readings`, mismatchedDevicePayload);
        expect(mismatch.status).toBe(422);

        const invalidSignature = signedPayload({
            meterId: 1,
            deviceId: "ESP-001",
            sequence: 3,
            timestamp: Number(block.timestamp) + 1,
            voltageMv: 1,
            currentMa: 1,
            activePowerMw: 1,
            energyWh: 1,
            powerFactor: 1,
            tamperDetected: true,
        }, enrollmentKeys);
        const invalid = await postReading(`${serverUrl}/readings`, invalidSignature);
        expect(invalid.status).toBe(422);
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

        const response = await postReading(`${serverUrl}/readings`, payload);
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

        const response = await postReading(`${serverUrl}/readings`, payload);
        // Um revert do contrato é rejeição definitiva deste payload (422), não um erro transitório a reenviar.
        expect(response.status).toBe(422);
        expect((await response.json<ReadingBody>()).error).toContain("TamperAlreadyDetected");

        const reading = await publicClient.readContract({
            address: registryAddress,
            abi: artifact.abi,
            functionName: "getLatestReading",
            args: [1n],
        }) as { sequence: bigint; tamperDetected: boolean };
        expect(reading.sequence).toBe(2n);
        expect(reading.tamperDetected).toBe(true);
    });

    it("rejects a reading whose deviceId is outside the format, without a transaction (B6)", async () => {
        const nonceBefore = await oracleNonce();
        const countBefore = await readContract<bigint>("getReadingCount", [1n]);
        const response = await postReading(`${serverUrl}/readings`, signedPayload({ meterId: 1, deviceId: "-ESP-001", sequence: 99, timestamp: 99, voltageMv: 1, currentMa: 1, activePowerMw: 1, energyWh: 1, powerFactor: 1, tamperDetected: false }));
        expect(response.status).toBe(422);
        expect(await oracleNonce()).toBe(nonceBefore);
        expect(await readContract<bigint>("getReadingCount", [1n])).toBe(countBefore);
    });

    it("rejects unknown meters before sending a transaction", async () => {
        const response = await postReading(`${serverUrl}/readings`, signedPayload({ meterId: 999, deviceId: "ESP-001", sequence: 2, timestamp: 2, voltageMv: 1, currentMa: 1, activePowerMw: 1, energyWh: 1, powerFactor: 1, tamperDetected: false }));
        expect(response.status).toBe(422);
    });

    it("rejects inactive meters before sending a transaction", async () => {
        const block = await publicClient.getBlock();
        const response = await postReading(`${serverUrl}/readings`, signedPayload({ meterId: 2, deviceId: "ESP-002", sequence: 1, timestamp: Number(block.timestamp), voltageMv: 1, currentMa: 1, activePowerMw: 1, energyWh: 1, powerFactor: 1, tamperDetected: false }), "ESP-002");
        expect(response.status).toBe(422);
    });

    it("returns blockchain error for a non-increasing sequence", async () => {
        const block = await publicClient.getBlock();
        const response = await postReading(`${serverUrl}/readings`, signedPayload({ meterId: 1, deviceId: "ESP-001", sequence: 1, timestamp: Number(block.timestamp), voltageMv: 1, currentMa: 1, activePowerMw: 1, energyWh: 1, powerFactor: 1, tamperDetected: true }));
        expect(response.status).toBe(409);
    });

    it("records one transaction per period and conserves the cumulative energy across summaries", async () => {
        const energies = [1000, 1180, 1180, 1420, 1700];
        const nonceBefore = await oracleNonce();

        for (const [index, energyWh] of energies.entries()) {
            await advanceDays(1);
            const payload = periodicPayload(index + 1, await chainTimestamp(), energyWh);
            const response = await postReading(`${serverUrl}/readings`, payload, periodicDeviceId);
            const body = await response.json<ReadingBody>();
            expect(response.status, body.error).toBe(201);
            expect(body.status).toBe("recorded");
            periodicPayloads.push(payload);

            expect(await readContract<bigint>("getReadingCount", [periodicMeterId])).toBe(BigInt(index + 1));
            expect((await readContract<{ lastEnergyWh: bigint }>("getMeter", [periodicMeterId])).lastEnergyWh).toBe(BigInt(energyWh));
        }

        // Exatamente uma transação do Oracle por período aceito.
        expect(await oracleNonce() - nonceBefore).toBe(energies.length);

        const summaries = await periodicSummaries();
        expect(summaries.map((summary) => summary.consumptionWh)).toEqual([1000n, 180n, 0n, 240n, 280n]);
        for (let index = 1; index < summaries.length; index++) {
            expect(summaries[index].previousEnergyWh).toBe(summaries[index - 1].energyWh);
        }
        const total = summaries.reduce((sum, summary) => sum + summary.consumptionWh, 0n);
        expect(total).toBe(1700n);
        expect(total - summaries[0].consumptionWh).toBe(1700n - 1000n);
    });

    it("acknowledges an exact resend of the latest summary from on-chain state, even on a fresh Oracle instance", async () => {
        const restarted = createOracleServer(oracleConfig);
        await new Promise<void>((resolve) => restarted.listen(0, resolve));
        try {
            const address = restarted.address();
            if (!address || typeof address === "string") throw new Error("restarted Oracle did not expose a port");
            const nonceBefore = await oracleNonce();

            const response = await postReading(`https://127.0.0.1:${address.port}/readings`, periodicPayloads[4], periodicDeviceId);
            const body = await response.json<ReadingBody>();
            expect(response.status).toBe(200);
            expect(body).toMatchObject({ success: true, status: "already-recorded", transactionHash: null });
            expect(await oracleNonce()).toBe(nonceBefore);
            expect(await readContract<bigint>("getReadingCount", [periodicMeterId])).toBe(5n);
        } finally {
            await new Promise<void>((resolve, reject) => restarted.close((error) => (error ? reject(error) : resolve())));
        }
    });

    it("does not treat an older resend or a conflicting reuse of the sequence as success", async () => {
        const nonceBefore = await oracleNonce();

        const older = await postReading(`${serverUrl}/readings`, periodicPayloads[2], periodicDeviceId);
        expect(older.status).toBe(409);
        expect((await older.json<ReadingBody>()).error).toContain("behind");

        const conflicting = periodicPayload(5, periodicPayloads[4].timestamp, 1750);
        const conflict = await postReading(`${serverUrl}/readings`, conflicting, periodicDeviceId);
        expect(conflict.status).toBe(409);
        expect((await conflict.json<ReadingBody>()).error).toContain("sequence conflict");

        expect(await oracleNonce()).toBe(nonceBefore);
        expect(await readContract<bigint>("getReadingCount", [periodicMeterId])).toBe(5n);
    });

    it("rejects a decreasing energy counter before sending a transaction", async () => {
        await advanceDays(1);
        const nonceBefore = await oracleNonce();
        const response = await postReading(`${serverUrl}/readings`, periodicPayload(6, await chainTimestamp(), 1600), periodicDeviceId);
        expect(response.status).toBe(409);
        expect((await response.json<ReadingBody>()).error).toContain("energy counter decreased");
        expect(await oracleNonce()).toBe(nonceBefore);
    });

    it("answers 504 on a confirmation timeout, never broadcasts twice, and acknowledges once mined", async () => {
        const payload = periodicPayload(6, await chainTimestamp() + 1, 1950);
        const minedBefore = await oracleNonce("latest");
        await testClient.setAutomine(false);
        try {
            const first = await postReading(`${serverUrl}/readings`, payload, periodicDeviceId);
            expect(first.status).toBe(504);
            expect((await first.json<ReadingBody>()).error).toContain("retry the same reading");

            const retry = await postReading(`${serverUrl}/readings`, payload, periodicDeviceId);
            expect(retry.status).toBe(504);
            // Uma transação no mempool, apesar de duas requisições.
            expect(await oracleNonce("pending") - minedBefore).toBe(1);

            await testClient.mine({ blocks: 1 });
        } finally {
            await testClient.setAutomine(true);
        }

        const afterMining = await postReading(`${serverUrl}/readings`, payload, periodicDeviceId);
        const body = await afterMining.json<ReadingBody>();
        expect(afterMining.status).toBe(200);
        expect(body.status).toBe("already-recorded");
        expect(await oracleNonce("latest") - minedBefore).toBe(1);
        expect(await readContract<bigint>("getReadingCount", [periodicMeterId])).toBe(6n);
        periodicPayloads.push(payload);
    });

    it("reports tamper immediately mid-period as one extra reading and keeps the latch afterwards", async () => {
        const nonceBefore = await oracleNonce();
        const tamper = periodicPayload(7, await chainTimestamp() + 1, 1990, true);
        const response = await postReading(`${serverUrl}/readings`, tamper, periodicDeviceId);
        const body = await response.json<ReadingBody>();
        expect(response.status, body.error).toBe(201);

        const receipt = await publicClient.getTransactionReceipt({ hash: body.transactionHash as Hex });
        expect(parseEventLogs({ abi: artifact.abi, logs: receipt.logs, eventName: "TamperDetected" })).toHaveLength(1);

        await advanceDays(1);
        const next = await postReading(`${serverUrl}/readings`, periodicPayload(8, await chainTimestamp(), 2300, true), periodicDeviceId);
        expect(next.status).toBe(201);

        const back = await postReading(`${serverUrl}/readings`, periodicPayload(9, await chainTimestamp() + 1, 2400, false), periodicDeviceId);
        expect(back.status).toBe(422);
        expect((await back.json<ReadingBody>()).error).toContain("TamperAlreadyDetected");
        expect(await oracleNonce() - nonceBefore).toBe(2);

        const summaries = await periodicSummaries();
        expect(summaries).toHaveLength(8);
        expect(summaries.at(-2)).toMatchObject({ previousEnergyWh: 1950n, energyWh: 1990n, consumptionWh: 40n, tamperDetected: true });
        const total = summaries.reduce((sum, summary) => sum + summary.consumptionWh, 0n);
        expect(total).toBe((await readContract<{ lastEnergyWh: bigint }>("getMeter", [periodicMeterId])).lastEnergyWh);
        expect(total).toBe(2300n);
    });

    it("rejects readings while the meter firmware is revoked and accepts them after re-authorization", async () => {
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "revokeFirmware", args: [1n] });
        const payload = periodicPayload(9, await chainTimestamp() + 1, 2400, true);
        const nonceBefore = await oracleNonce();
        try {
            const rejected = await postReading(`${serverUrl}/readings`, payload, periodicDeviceId);
            expect(rejected.status).toBe(422);
            expect((await rejected.json<ReadingBody>()).error).toContain("FirmwareNotAuthorized");
            expect(await oracleNonce()).toBe(nonceBefore);
        } finally {
            await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "authorizeFirmware", args: [1n] });
        }
        expect((await postReading(`${serverUrl}/readings`, payload, periodicDeviceId)).status).toBe(201);
    });

    it("serves the on-chain device configuration and records the running firmware only when it changes", async () => {
        type ConfigBody = { success: boolean; targetFirmware: { version: number; sha256: string; securityVersion: number } | null; reportIntervalSeconds: number; error?: string };
        const first = await postReading(`${serverUrl}/device-config`, { runningFirmwareVersion: 1 });
        expect(first.status).toBe(200);
        expect(await first.json<ConfigBody>()).toMatchObject({
            success: true,
            targetFirmware: { version: 1, sha256: stringToHex("firmware-1", { size: 32 }).slice(2), securityVersion: 1 },
            reportIntervalSeconds: 0,
            tamperDetected: true, // latch acionado no teste de tamper acima
        });
        // A transação do relato é enviada depois da resposta (o dispositivo tem timeout HTTP curto).
        await expect.poll(() => readContract<bigint>("runningFirmwareVersion", [1n]), { timeout: 5000 }).toBe(1n);

        // Mesma versão de novo: a configuração é servida sem nova transação.
        const nonceBefore = await oracleNonce();
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "setMeterReportInterval", args: [1n, 300n] });
        const second = await postReading(`${serverUrl}/device-config`, { runningFirmwareVersion: 1 });
        expect((await second.json<ConfigBody>()).reportIntervalSeconds).toBe(300);
        expect(await oracleNonce()).toBe(nonceBefore);

        // Um build não registrado não é gravado, mas o dispositivo ainda recebe a configuração.
        const unknownBuild = await postReading(`${serverUrl}/device-config`, { runningFirmwareVersion: 42 });
        expect(unknownBuild.status).toBe(200);
        expect(await readContract<bigint>("runningFirmwareVersion", [1n])).toBe(1n);

        // Um alvo revogado nunca é oferecido para instalação.
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "revokeFirmware", args: [1n] });
        try {
            const revoked = await postReading(`${serverUrl}/device-config`, { runningFirmwareVersion: 1 });
            expect((await revoked.json<ConfigBody>()).targetFirmware).toBeNull();
        } finally {
            await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "authorizeFirmware", args: [1n] });
        }

        // Uma versão que o dispositivo não consegue representar (32 bits) nunca é oferecida.
        const huge = 2n ** 32n;
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "registerFirmware", args: [huge, stringToHex("firmware-huge", { size: 32 }), 1n, "Notas de teste"] });
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "authorizeFirmware", args: [huge] });
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "setMeterFirmware", args: [1n, huge] });
        try {
            const oversized = await postReading(`${serverUrl}/device-config`, { runningFirmwareVersion: 1 });
            expect((await oversized.json<ConfigBody>()).targetFirmware).toBeNull();
        } finally {
            await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "setMeterFirmware", args: [1n, 1n] });
        }

        expect((await postReading(`${serverUrl}/device-config`, { runningFirmwareVersion: 0 })).status).toBe(422);
        expect((await postReading(`${serverUrl}/device-config`, { runningFirmwareVersion: 1 }, "ESP-999")).status).toBe(422);
        await expect(postJson(`${serverUrl}/device-config`, { runningFirmwareVersion: 1 })).rejects.toThrow();
    });

    it("accepts a reading after the chain was idle longer than the timestamp skew (no block mined meanwhile)", async () => {
        // Anvil ocioso: o relógio avança, mas nenhum bloco é minerado, então o timestamp do último bloco fica defasado.
        await testClient.increaseTime({ seconds: 3_600 });
        const latest = Number((await publicClient.getBlock()).timestamp);
        // O ESP-004 já acionou o latch de tamper num teste anterior, então tamperDetected continua true.
        const payload = periodicPayload(10, latest + 3_600, 2600, true);
        const response = await postReading(`${serverUrl}/readings`, payload, periodicDeviceId);
        expect(response.status).toBe(201);
    });

    it("records the measured image hash and the contract refuses readings while it diverges", async () => {
        const firmware1 = stringToHex("firmware-1", { size: 32 }).slice(2);
        const unpublished = "ab".repeat(32);
        const report = (sha256?: string) =>
            postReading(`${serverUrl}/device-config`, { runningFirmwareVersion: 1, ...(sha256 ? { runningFirmwareSha256: sha256 } : {}) }, periodicDeviceId);

        expect((await report(unpublished.toUpperCase())).status).toBe(200);
        await expect.poll(() => readContract<`0x${string}`>("runningFirmwareHash", [periodicMeterId]), { timeout: 5000 }).toBe(`0x${unpublished}`);
        expect(await readContract<boolean>("isRunningFirmwareDivergent", [periodicMeterId])).toBe(true);

        const latest = Number((await publicClient.getBlock()).timestamp);
        const blocked = await postReading(`${serverUrl}/readings`, periodicPayload(11, latest + 10, 2700, true), periodicDeviceId);
        expect(blocked.status).toBe(422);

        // Mesmo hash de novo: sem nova transação. O relato que confere libera o medidor.
        const nonceBefore = await oracleNonce();
        expect((await report(unpublished)).status).toBe(200);
        expect(await oracleNonce()).toBe(nonceBefore);
        expect((await report(firmware1)).status).toBe(200);
        await expect.poll(() => readContract<boolean>("isRunningFirmwareDivergent", [periodicMeterId]), { timeout: 5000 }).toBe(false);
        expect((await postReading(`${serverUrl}/readings`, periodicPayload(12, latest + 20, 2700, true), periodicDeviceId)).status).toBe(201);

        // Firmware antigo (sem o campo): "não informado", não bloqueia; formato inválido é recusado.
        expect((await report()).status).toBe(200);
        await expect.poll(() => readContract<`0x${string}`>("runningFirmwareHash", [periodicMeterId]), { timeout: 5000 }).toBe(`0x${"00".repeat(32)}`);
        expect(await readContract<boolean>("isRunningFirmwareDivergent", [periodicMeterId])).toBe(false);
        expect((await report("xyz")).status).toBe(422);
    });

    it("answers the device configuration before the running-firmware transaction is mined", async () => {
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "registerFirmware", args: [2n, stringToHex("firmware-2", { size: 32 }), 1n, "Notas de teste"] });
        await testClient.setAutomine(false);
        try {
            const started = Date.now();
            const response = await postReading(`${serverUrl}/device-config`, { runningFirmwareVersion: 2 });
            expect(response.status).toBe(200);
            // Com automine desligado o recibo nunca chega: um 200 aqui prova que a resposta não espera por ele.
            expect(Date.now() - started).toBeLessThan(3000);
            expect(await readContract<bigint>("runningFirmwareVersion", [1n])).toBe(1n);
            await expect.poll(async () => (await publicClient.getBlock({ blockTag: "pending", includeTransactions: false })).transactions.length, { timeout: 5000 }).toBeGreaterThan(0);
            await testClient.mine({ blocks: 1 });
        } finally {
            await testClient.setAutomine(true);
        }
        await expect.poll(() => readContract<bigint>("runningFirmwareVersion", [1n]), { timeout: 5000 }).toBe(2n);
    });

    it("bills the period between two daily snapshots with the exact consumption", async () => {
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "setMeterCustomer", args: [periodicMeterId, customerAddress] });
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "setTariff", args: [100n] });
        const dueDate = BigInt(await chainTimestamp() + 7 * 86_400);
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "createBill", args: [periodicMeterId, 0n, 4n, dueDate] });

        const billIds = await readContract<bigint[]>("getBillIdsForMeter", [periodicMeterId]);
        const bill = await readContract<{ consumptionWh: bigint; amountWei: bigint; periodStart: bigint; periodEnd: bigint }>("getBill", [billIds.at(-1)]);
        expect(bill.consumptionWh).toBe(700n);
        expect(bill.amountWei).toBe(70_000n);
        expect(bill.periodStart).toBe(BigInt(periodicPayloads[0].timestamp));
        expect(bill.periodEnd).toBe(BigInt(periodicPayloads[4].timestamp));

        await expect(writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "createBill", args: [periodicMeterId, 0n, 4n, dueDate] })).rejects.toThrow(/BillAlreadyExists/);
    });

    it("delivers a proposed firmware only after the customer approves it", async () => {
        type ConfigBody = { targetFirmware: { version: number } | null };
        // O ESP-004 tem cliente desde o teste de cobrança (conta #1, que aqui também é a chave do Oracle).
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "registerFirmware", args: [3n, stringToHex("firmware-3", { size: 32 }), 1n, "Notas de teste"] });
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "authorizeFirmware", args: [3n] });
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "proposeMeterFirmware", args: [periodicMeterId, 3n] });

        const pending = await postReading(`${serverUrl}/device-config`, { runningFirmwareVersion: 1 }, periodicDeviceId);
        expect((await pending.json<ConfigBody>()).targetFirmware?.version).toBe(1);

        const approval = await oracleClient.writeContract({ address: registryAddress, abi: artifact.abi, functionName: "approveMeterFirmware", args: [periodicMeterId, 3n] });
        await publicClient.waitForTransactionReceipt({ hash: approval });
        const approved = await postReading(`${serverUrl}/device-config`, { runningFirmwareVersion: 1 }, periodicDeviceId);
        expect((await approved.json<ConfigBody>()).targetFirmware?.version).toBe(3);
    });

    it("reports the cleared tamper latch to the device and accepts tamper=false after the distributor clears it", async () => {
        type ConfigBody = { tamperDetected: boolean };
        expect((await (await postReading(`${serverUrl}/device-config`, { runningFirmwareVersion: 1 })).json<ConfigBody>()).tamperDetected).toBe(true);
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "clearTamper", args: [1n, "OS 123: lacre conferido"] });
        expect((await (await postReading(`${serverUrl}/device-config`, { runningFirmwareVersion: 1 })).json<ConfigBody>()).tamperDetected).toBe(false);

        const meter = await readContract<{ lastSequence: bigint; lastTimestamp: bigint; lastEnergyWh: bigint }>("getMeter", [1n]);
        const timestamp = Math.max(Number(meter.lastTimestamp), await chainTimestamp()) + 1;
        const response = await postReading(`${serverUrl}/readings`, signedPayload({
            meterId: 1, deviceId: "ESP-001", sequence: Number(meter.lastSequence) + 1, timestamp, voltageMv: 220000, currentMa: 1000,
            activePowerMw: 220000000, energyWh: Number(meter.lastEnergyWh) + 10, powerFactor: 950, tamperDetected: false,
        }));
        expect(response.status).toBe(201);
        expect((await readContract<{ tamperDetected: boolean }>("getLatestReading", [1n])).tamperDetected).toBe(false);
    });

    it("returns authorization error after Oracle is revoked", async () => {
        await writeAndWait({ address: registryAddress, abi: artifact.abi, functionName: "revokeOracle", args: [oracle.address] });
        const block = await publicClient.getBlock();
        const response = await postReading(`${serverUrl}/readings`, signedPayload({ meterId: 1, deviceId: "ESP-001", sequence: 2, timestamp: Number(block.timestamp), voltageMv: 1, currentMa: 1, activePowerMw: 1, energyWh: 1, powerFactor: 1, tamperDetected: true }));
        expect(response.status).toBe(502);
    });
});
