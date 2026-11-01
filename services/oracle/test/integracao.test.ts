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
import { hashCanonicoLeitura } from "../src/canonico.js";
import { ArmazenamentoTokensAtivacao } from "../src/ativacao-tokens.js";
import { textoCanonicoAtivacao } from "../src/ativacao.js";
import { criarServidorAtivacaoOracle, criarServidorHttpOracle, criarServidorOracle } from "../src/servidor.js";
import type { ConfigOracle } from "../src/tipos.js";
import { validarPayloadAtivacao } from "../src/validacao.js";

const chaveOwner = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex;
const chaveOracle = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex;
const urlRpc = process.env.ORACLE_URL_RPC;
if (!urlRpc) throw new Error("ORACLE_URL_RPC é obrigatório na integração (Anvil efêmero, nunca a porta 8545 de dev).");
const owner = privateKeyToAccount(chaveOwner);
const oracle = privateKeyToAccount(chaveOracle);
const clienteOracle = createWalletClient({ account: oracle, chain: anvil, transport: http(urlRpc), pollingInterval: 250 });
const chavesDispositivo = generateKeyPairSync("ed25519");
const chavePublicaDispositivoDer = chavesDispositivo.publicKey.export({ format: "der", type: "spki" });
const chavePublicaDispositivo = `0x${chavePublicaDispositivoDer.subarray(-32).toString("hex")}`;
const chavesAtivacao = generateKeyPairSync("ed25519");
const chavePublicaAtivacaoDer = chavesAtivacao.publicKey.export({ format: "der", type: "spki" });
const chavePublicaAtivacao = `0x${chavePublicaAtivacaoDer.subarray(-32).toString("hex")}`;
const caminhoArtefato = new URL("../../../contracts/out/RegistroEnergia.sol/RegistroEnergia.json", import.meta.url);
const artefato = JSON.parse(readFileSync(caminhoArtefato, "utf8")) as { abi: Abi; bytecode: { object: string } };
const clientePublico = createPublicClient({ chain: anvil, transport: http(urlRpc), pollingInterval: 250 });
const clienteOwner = createWalletClient({ account: owner, chain: anvil, transport: http(urlRpc), pollingInterval: 250 });
const clienteTeste = createTestClient({ chain: anvil, mode: "anvil", transport: http(urlRpc) });
const chavesPeriodicas = generateKeyPairSync("ed25519");
const chavePublicaPeriodica = `0x${chavesPeriodicas.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex")}` as Hex;
// Versão informativa do firmware no cadastro dos medidores de teste (1.0.0).
const versaoFirmware = 10_000n;
const idDispositivoPeriodico = "ESP-004";
const enderecoCliente = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

let enderecoRegistro: `0x${string}`;
let configOracle: ConfigOracle;
let idMedidorPeriodico: bigint;
const payloadsPeriodicos: ReturnType<typeof payloadPeriodico>[] = [];
let servidor: ReturnType<typeof criarServidorOracle>;
let servidorAtivacao: ReturnType<typeof criarServidorAtivacaoOracle>;
let urlServidor: string;
let urlAtivacao: string;
let dirCertificados: string;
let certificadoCa: string;
let certificadoCaCliente: string;
let certificadoCaNaoConfiavel: string;
let certificadosCliente: Map<string, { cert: string; key: string }>;
let csrsAtivacao: Map<string, string>;
let caminhoTokens: string;

function postarJson(
    url: string,
    payload: unknown,
    ca = certificadoCa,
    cliente?: { cert: string; key: string },
): Promise<{ codigo: number; json: <T>() => Promise<T> }> {
    return new Promise((resolve, reject) => {
        const requisicao = httpsRequest(url, {
            method: "POST",
            ca,
            cert: cliente?.cert,
            key: cliente?.key,
            headers: { "content-type": "application/json" },
        }, (resposta) => {
            const pedacos: Buffer[] = [];
            resposta.on("data", (pedaco: Buffer) => pedacos.push(pedaco));
            resposta.on("end", () => {
                const conteudo = Buffer.concat(pedacos).toString("utf8");
                resolve({
                    codigo: resposta.statusCode ?? 0,
                    json: async <T>() => JSON.parse(conteudo) as T,
                });
            });
        });
        requisicao.on("error", reject);
        requisicao.end(JSON.stringify(payload));
    });
}

function postarLeitura(url: string, payload: unknown, idDispositivo = "ESP-001") {
    const cliente = certificadosCliente.get(idDispositivo);
    if (!cliente) throw new Error(`Falta o certificado de integração de ${idDispositivo}`);
    return postarJson(url, payload, certificadoCa, cliente);
}

function postarJsonSemTls(url: string, payload: unknown): Promise<{ codigo: number }> {
    return new Promise((resolve, reject) => {
        const requisicao = httpRequest(url, { method: "POST", headers: { "content-type": "application/json" } }, (resposta) => {
            resposta.resume();
            resposta.on("end", () => resolve({ codigo: resposta.statusCode ?? 0 }));
        });
        requisicao.on("error", reject);
        requisicao.end(JSON.stringify(payload));
    });
}

function gerarCertificadosTeste(): {
    caminhoCa: string;
    caminhoCaCliente: string;
    caminhoCertServidor: string;
    caminhoChaveServidor: string;
} {
    dirCertificados = mkdtempSync(join(tmpdir(), "oracle-tls-"));
    const caminhoChaveCa = join(dirCertificados, "ca.key");
    const caminhoCa = join(dirCertificados, "ca.crt");
    const caminhoChaveCaCliente = join(dirCertificados, "cliente-ca.key");
    const caminhoCaCliente = join(dirCertificados, "cliente-ca.crt");
    const caminhoCaNaoConfiavel = join(dirCertificados, "untrusted-ca.crt");
    const caminhoChaveServidor = join(dirCertificados, "servidor.key");
    const caminhoCsrServidor = join(dirCertificados, "servidor.csr");
    const caminhoCertServidor = join(dirCertificados, "servidor.crt");
    const caminhoExtensoes = join(dirCertificados, "servidor.ext");

    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", caminhoChaveCa, "-out", caminhoCa, "-subj", "/CN=Oracle integration CA", "-days", "1"], { stdio: "ignore" });
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dirCertificados, "untrusted-ca.key"), "-out", caminhoCaNaoConfiavel, "-subj", "/CN=Untrusted integration CA", "-days", "1"], { stdio: "ignore" });
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", caminhoChaveCaCliente, "-out", caminhoCaCliente, "-subj", "/CN=Oracle integration Client CA", "-days", "1", "-addext", "basicConstraints=critical,CA:TRUE,pathlen:1", "-addext", "keyUsage=critical,keyCertSign,cRLSign"], { stdio: "ignore" });
    execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", caminhoChaveServidor, "-out", caminhoCsrServidor, "-subj", "/CN=127.0.0.1"], { stdio: "ignore" });
    writeFileSync(caminhoExtensoes, "subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n");
    execFileSync("openssl", ["x509", "-req", "-in", caminhoCsrServidor, "-CA", caminhoCa, "-CAkey", caminhoChaveCa, "-CAcreateserial", "-out", caminhoCertServidor, "-days", "1", "-sha256", "-extfile", caminhoExtensoes], { stdio: "ignore" });
    certificadoCa = readFileSync(caminhoCa, "utf8");
    certificadoCaCliente = readFileSync(caminhoCaCliente, "utf8");
    certificadoCaNaoConfiavel = readFileSync(caminhoCaNaoConfiavel, "utf8");

    certificadosCliente = new Map();
    csrsAtivacao = new Map();
    for (const idDispositivo of ["ESP-001", "ESP-002", "ESP-003", idDispositivoPeriodico, "ESP-999", "bad:value"]) {
        certificadosCliente.set(idDispositivo, emitirCertificadoCliente(idDispositivo, caminhoCaCliente, caminhoChaveCaCliente));
    }
    certificadosCliente.set("wrong-ca", emitirCertificadoCliente("ESP-001", caminhoCaNaoConfiavel, join(dirCertificados, "untrusted-ca.key")));
    certificadosCliente.set("expired", emitirCertificadoCliente("ESP-001", caminhoCaCliente, caminhoChaveCaCliente, 0));
    for (const idDispositivo of ["ESP-003", "ESP-OTHER", "ESP-999"]) csrAtivacao(idDispositivo);
    return { caminhoCa, caminhoCaCliente, caminhoCertServidor, caminhoChaveServidor };
}

function emitirCertificadoCliente(idDispositivo: string, caminhoCa: string, caminhoChaveCa: string, dias = 1) {
    const base = `cliente-${idDispositivo.replace(/[^A-Za-z0-9]/g, "_")}-${dias}-${Math.random().toString(16).slice(2)}`;
    const caminhoChave = join(dirCertificados, `${base}.key`);
    const caminhoCsr = join(dirCertificados, `${base}.csr`);
    const caminhoCert = join(dirCertificados, `${base}.crt`);
    const caminhoExtensao = join(dirCertificados, `${base}.ext`);
    const subjectAltName = `URI:urn:tcc:dispositivo:${idDispositivo}`;
    writeFileSync(caminhoExtensao, `subjectAltName=${subjectAltName}\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n`);
    execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", caminhoChave, "-out", caminhoCsr, "-subj", `/CN=${idDispositivo.replaceAll(":", "_")}`], { stdio: "ignore" });
    execFileSync("openssl", ["x509", "-req", "-in", caminhoCsr, "-CA", caminhoCa, "-CAkey", caminhoChaveCa, "-CAcreateserial", "-out", caminhoCert, "-days", String(dias), "-sha256", "-extfile", caminhoExtensao], { stdio: "ignore" });
    return { cert: readFileSync(caminhoCert, "utf8"), key: readFileSync(caminhoChave, "utf8") };
}

function payloadAssinado<T extends Record<string, unknown>>(payload: T, chaves = chavesDispositivo): T & { assinatura: string } {
    const entradaAssinatura = {
        ...payload,
        idMedidor: BigInt(String(payload.idMedidor)),
        sequencia: BigInt(String(payload.sequencia)),
        timestamp: BigInt(String(payload.timestamp)),
        tensaoMv: BigInt(String(payload.tensaoMv)),
        correnteMa: BigInt(String(payload.correnteMa)),
        potenciaAtivaMw: BigInt(String(payload.potenciaAtivaMw)),
        energiaWh: BigInt(String(payload.energiaWh)),
        fatorPotencia: Number(payload.fatorPotencia),
        violacaoDetectada: Boolean(payload.violacaoDetectada),
        idDispositivo: String(payload.idDispositivo),
    };
    const assinatura = sign(null, hashCanonicoLeitura(entradaAssinatura), chaves.privateKey);
    return { ...payload, assinatura: `0x${assinatura.toString("hex")}` };
}

function csrAtivacao(idDispositivo: string): string {
    const guardado = csrsAtivacao.get(idDispositivo);
    if (guardado) return guardado;
    const base = `ativacao-${idDispositivo.replace(/[^A-Za-z0-9]/g, "_")}`;
    const caminhoChave = join(dirCertificados, `${base}.key`);
    const caminhoCsr = join(dirCertificados, `${base}.csr`);
    execFileSync("openssl", [
        "req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
        "-keyout", caminhoChave, "-out", caminhoCsr, "-subj", `/CN=${idDispositivo.replaceAll(":", "_")}`,
        "-addext", `subjectAltName=URI:urn:tcc:dispositivo:${idDispositivo}`,
    ], { stdio: "ignore" });
    const csr = readFileSync(caminhoCsr, "utf8");
    csrsAtivacao.set(idDispositivo, csr);
    return csr;
}

function ativacaoAssinada(
    payload: { idMedidor: number; idDispositivo: string; chavePublica: string; tokenAtivacao: string; csrTls?: string },
    chaves = chavesAtivacao,
) {
    const payloadCompleto = { ...payload, csrTls: payload.csrTls ?? csrAtivacao(payload.idDispositivo) };
    const ativacao = validarPayloadAtivacao({ ...payloadCompleto, prova: `0x${"00".repeat(64)}` });
    const hash = createHash("sha256").update(textoCanonicoAtivacao(ativacao), "utf8").digest();
    return { ...payloadCompleto, prova: `0x${sign(null, hash, chaves.privateKey).toString("hex")}` };
}

async function escreverEEsperar(requisicao: Parameters<typeof clienteOwner.writeContract>[0]) {
    const hash = await clienteOwner.writeContract(requisicao);
    return clientePublico.waitForTransactionReceipt({ hash });
}

function payloadPeriodico(sequencia: number, timestamp: number, energiaWh: number, violacaoDetectada = false) {
    return payloadAssinado({
        idMedidor: Number(idMedidorPeriodico),
        idDispositivo: idDispositivoPeriodico,
        sequencia,
        timestamp,
        tensaoMv: 220000,
        correnteMa: 1000,
        potenciaAtivaMw: 220000000,
        energiaWh,
        fatorPotencia: 1000,
        violacaoDetectada,
    }, chavesPeriodicas);
}

async function timestampChain(): Promise<number> {
    return Number((await clientePublico.getBlock()).timestamp);
}

async function avancarDias(dias: number) {
    await clienteTeste.increaseTime({ seconds: dias * 86_400 });
    await clienteTeste.mine({ blocks: 1 });
}

function nonceOracle(blockTag: "latest" | "pending" = "pending") {
    return clientePublico.getTransactionCount({ address: oracle.address, blockTag });
}

async function lerContrato<T>(functionName: string, args: readonly unknown[]): Promise<T> {
    return await clientePublico.readContract({ address: enderecoRegistro, abi: artefato.abi, functionName, args }) as T;
}

async function resumosPeriodicos() {
    const eventos = await clientePublico.getContractEvents({
        address: enderecoRegistro,
        abi: artefato.abi,
        eventName: "ResumoEnergiaRegistrado",
        args: { idMedidor: idMedidorPeriodico },
        fromBlock: 0n,
    });
    return eventos.map((evento) => (evento as unknown as {
        args: { sequencia: bigint; energiaAnteriorWh: bigint; energiaWh: bigint; consumoWh: bigint; violacaoDetectada: boolean };
    }).args);
}

type CorpoLeitura = { sucesso: boolean; estado?: string; hashTransacao?: string | null; erro?: string };

describe("integração do Oracle com o Anvil", () => {
    beforeAll(async () => {
        const certificados = gerarCertificadosTeste();
        const hashImplantacao = await clienteOwner.deployContract({ abi: artefato.abi, bytecode: artefato.bytecode.object as Hex });
        const implantacao = await clientePublico.waitForTransactionReceipt({ hash: hashImplantacao });
        if (!implantacao.contractAddress) throw new Error("a implantação do RegistroEnergia não devolveu endereço");
        enderecoRegistro = implantacao.contractAddress;

        const abi = artefato.abi;
        const idMedidor = 1n;
        await escreverEEsperar({ address: enderecoRegistro, abi, functionName: "autorizarOracle", args: [oracle.address] });
        await escreverEEsperar({ address: enderecoRegistro, abi, functionName: "registrarMedidor", args: [stringToHex("ESP-001", { size: 32 }), stringToHex("cadastro-001", { size: 32 }), versaoFirmware] });
        const hashProvisionamento = await clienteOracle.writeContract({
            address: enderecoRegistro,
            abi,
            functionName: "provisionarDispositivo",
            args: [idMedidor, chavePublicaDispositivo as Hex],
        });
        await clientePublico.waitForTransactionReceipt({ hash: hashProvisionamento });
        await escreverEEsperar({ address: enderecoRegistro, abi, functionName: "registrarMedidor", args: [stringToHex("ESP-002", { size: 32 }), stringToHex("cadastro-002", { size: 32 }), versaoFirmware] });
        await escreverEEsperar({ address: enderecoRegistro, abi, functionName: "desativarMedidor", args: [2n] });
        await escreverEEsperar({ address: enderecoRegistro, abi, functionName: "registrarMedidor", args: [stringToHex("ESP-003", { size: 32 }), stringToHex("cadastro-003", { size: 32 }), versaoFirmware] });
        await escreverEEsperar({ address: enderecoRegistro, abi, functionName: "registrarMedidor", args: [stringToHex(idDispositivoPeriodico, { size: 32 }), stringToHex("cadastro-004", { size: 32 }), versaoFirmware] });
        idMedidorPeriodico = await clientePublico.readContract({
            address: enderecoRegistro,
            abi,
            functionName: "medidorDoDispositivo",
            args: [stringToHex(idDispositivoPeriodico, { size: 32 })],
        }) as bigint;
        const hashProvisionamentoPeriodico = await clienteOracle.writeContract({
            address: enderecoRegistro,
            abi,
            functionName: "provisionarDispositivo",
            args: [idMedidorPeriodico, chavePublicaPeriodica],
        });
        await clientePublico.waitForTransactionReceipt({ hash: hashProvisionamentoPeriodico });

        caminhoTokens = join(dirCertificados, "tokens-ativacao.json");
        const config: ConfigOracle = {
            urlRpc,
            chavePrivada: chaveOracle,
            enderecoRegistro: getAddress(enderecoRegistro),
            porta: 0,
            portaAtivacao: 0,
            hostEscuta: "127.0.0.1",
            tlsCaminhoCert: certificados.caminhoCertServidor,
            tlsCaminhoChave: certificados.caminhoChaveServidor,
            tlsCaminhoCaCliente: certificados.caminhoCaCliente,
            dirCsrAtivacao: join(dirCertificados, "csrs-clientes"),
            caminhoTokensAtivacao: caminhoTokens,
            validadeTokenAtivacaoSegundos: 60,
            prazoTransacaoMs: 5000,
        };
        configOracle = config;
        servidor = criarServidorOracle(config);
        servidorAtivacao = criarServidorAtivacaoOracle(config);
        await new Promise<void>((resolve) => servidor.listen(0, resolve));
        const endereco = servidor.address();
        if (!endereco || typeof endereco === "string") throw new Error("o servidor do Oracle não expôs porta");
        urlServidor = `https://127.0.0.1:${endereco.port}`;
        await new Promise<void>((resolve) => servidorAtivacao.listen(0, resolve));
        const enderecoAtivacao = servidorAtivacao.address();
        if (!enderecoAtivacao || typeof enderecoAtivacao === "string") throw new Error("o servidor de ativação do Oracle não expôs porta");
        urlAtivacao = `https://127.0.0.1:${enderecoAtivacao.port}`;
    });

    it("ativa uma vez por HTTPS e recusa token reutilizado e troca de chave", async () => {
        const tokens = new ArmazenamentoTokensAtivacao(caminhoTokens);
        const tokenVencido = tokens.criar(3n, 1, Date.now() - 2000);
        const respostaVencido = await postarJson(`${urlAtivacao}/ativacao`, ativacaoAssinada({
            idMedidor: 3,
            idDispositivo: "ESP-003",
            chavePublica: chavePublicaAtivacao,
            tokenAtivacao: tokenVencido,
        }));
        expect(respostaVencido.codigo).toBe(401);

        const tokenCsrDivergente = tokens.criar(3n, 60);
        const csrDivergente = ativacaoAssinada({
            idMedidor: 3,
            idDispositivo: "ESP-003",
            chavePublica: chavePublicaAtivacao,
            tokenAtivacao: tokenCsrDivergente,
            csrTls: csrAtivacao("ESP-999"),
        });
        expect((await postarJson(`${urlAtivacao}/ativacao`, csrDivergente)).codigo).toBe(422);

        const token = tokens.criar(3n, 60);
        const payload = ativacaoAssinada({
            idMedidor: 3,
            idDispositivo: "ESP-003",
            chavePublica: chavePublicaAtivacao,
            tokenAtivacao: token,
        });
        const resposta = await postarJson(`${urlAtivacao}/ativacao`, payload);
        expect(resposta.codigo).toBe(201);
        expect(readFileSync(join(dirCertificados, "csrs-clientes", "medidor-3.csr"), "utf8")).toBe(payload.csrTls);

        const cadastro = await clientePublico.readContract({
            address: enderecoRegistro,
            abi: artefato.abi,
            functionName: "getMedidor",
            args: [3n],
        }) as { idDispositivo: Hex; chavePublica: Hex; ativo: boolean };
        expect(cadastro.idDispositivo).toBe(stringToHex("ESP-003", { size: 32 }));
        expect(cadastro.chavePublica).toBe(chavePublicaAtivacao);
        expect(cadastro.ativo).toBe(true);

        const bloco = await clientePublico.getBlock();
        const leitura = payloadAssinado({
            idMedidor: 3,
            idDispositivo: "ESP-003",
            sequencia: 1,
            timestamp: Number(bloco.timestamp) + 1,
            tensaoMv: 220000,
            correnteMa: 1000,
            potenciaAtivaMw: 220000000,
            energiaWh: 1,
            fatorPotencia: 1000,
            violacaoDetectada: false,
        }, chavesAtivacao);
        expect((await postarLeitura(`${urlServidor}/leituras`, leitura, "ESP-003")).codigo).toBe(201);

        expect((await postarJson(`${urlAtivacao}/ativacao`, payload)).codigo).toBe(401);

        const outrasChaves = generateKeyPairSync("ed25519");
        const outraChavePublicaDer = outrasChaves.publicKey.export({ format: "der", type: "spki" });
        const outraChavePublica = `0x${outraChavePublicaDer.subarray(-32).toString("hex")}`;
        const tokenSubstituta = tokens.criar(3n, 60);
        const substituta = ativacaoAssinada({
            idMedidor: 3,
            idDispositivo: "ESP-003",
            chavePublica: outraChavePublica,
            tokenAtivacao: tokenSubstituta,
        }, outrasChaves);
        expect((await postarJson(`${urlAtivacao}/ativacao`, substituta)).codigo).toBe(409);

        const tokenApenasTls = tokens.criar(3n, 60);
        const ativacaoApenasTls = ativacaoAssinada({
            idMedidor: 3,
            idDispositivo: "ESP-003",
            chavePublica: chavePublicaAtivacao,
            tokenAtivacao: tokenApenasTls,
        });
        expect((await postarJson(`${urlAtivacao}/ativacao`, ativacaoApenasTls)).codigo).toBe(201);
    });

    it("recusa medidor divergente, inativo e desconhecido na ativação", async () => {
        const tokens = new ArmazenamentoTokensAtivacao(caminhoTokens);
        const tokenDivergente = tokens.criar(3n, 60);
        const divergente = ativacaoAssinada({
            idMedidor: 3,
            idDispositivo: "ESP-OTHER",
            chavePublica: chavePublicaAtivacao,
            tokenAtivacao: tokenDivergente,
        });
        expect((await postarJson(`${urlAtivacao}/ativacao`, divergente)).codigo).toBe(422);

        const tokenInativo = tokens.criar(2n, 60);
        const inativo = ativacaoAssinada({
            idMedidor: 2,
            idDispositivo: "ESP-002",
            chavePublica: chavePublicaAtivacao,
            tokenAtivacao: tokenInativo,
        });
        expect((await postarJson(`${urlAtivacao}/ativacao`, inativo)).codigo).toBe(422);

        const tokenDesconhecido = tokens.criar(999n, 60);
        const desconhecido = ativacaoAssinada({
            idMedidor: 999,
            idDispositivo: "ESP-999",
            chavePublica: chavePublicaAtivacao,
            tokenAtivacao: tokenDesconhecido,
        });
        expect((await postarJson(`${urlAtivacao}/ativacao`, desconhecido)).codigo).toBe(422);
    });

    it("recusa ativar um idDispositivo que o listener de leituras nunca autenticaria (B6)", async () => {
        // "-ESP-001" cabe em bytes32 e gera um CSR válido, mas o URI SAN não passaria no listener de leituras.
        const idDispositivo = "-ESP-001";
        await escreverEEsperar({ address: enderecoRegistro, abi: artefato.abi, functionName: "registrarMedidor", args: [stringToHex(idDispositivo, { size: 32 }), stringToHex("cadastro-b6", { size: 32 }), versaoFirmware] });
        const idMedidor = await lerContrato<bigint>("medidorDoDispositivo", [stringToHex(idDispositivo, { size: 32 })]);
        const tokens = new ArmazenamentoTokensAtivacao(caminhoTokens);
        const token = tokens.criar(idMedidor, 60);
        const chaves = generateKeyPairSync("ed25519");
        const chavePublica = `0x${chaves.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex")}`;
        const csrTls = csrAtivacao(idDispositivo);
        // Prova assinada sem passar pela validação (que agora recusa o ID antes de montar o texto canônico).
        const hash = createHash("sha256")
            .update(textoCanonicoAtivacao({ idMedidor, idDispositivo, chavePublica: chavePublica as Hex, tokenAtivacao: token, csrTls }), "utf8")
            .digest();
        const requisicao = { idMedidor: Number(idMedidor), idDispositivo, chavePublica, tokenAtivacao: token, csrTls, prova: `0x${sign(null, hash, chaves.privateKey).toString("hex")}` };

        const nonceAntes = await nonceOracle();
        expect((await postarJson(`${urlAtivacao}/ativacao`, requisicao)).codigo).toBe(422);
        expect(await nonceOracle()).toBe(nonceAntes);
        const medidor = await lerContrato<{ chavePublica: Hex }>("getMedidor", [idMedidor]);
        expect(medidor.chavePublica).toBe(`0x${"00".repeat(32)}`);
        // Recusado antes de consultar o token: ele continua válido.
        expect(tokens.buscar(token)).toBeDefined();

        for (const invalido of ["", "A".repeat(33)]) {
            const resposta = await postarJson(`${urlAtivacao}/ativacao`, { ...requisicao, idDispositivo: invalido });
            expect(resposta.codigo).toBe(422);
        }
        expect(await nonceOracle()).toBe(nonceAntes);
    });

    it("recusa ativação por HTTP sem TLS", async () => {
        const servidorHttp = criarServidorHttpOracle({
            urlRpc,
            chavePrivada: chaveOracle,
            enderecoRegistro: getAddress(enderecoRegistro),
            porta: 0,
            portaAtivacao: 0,
            hostEscuta: "127.0.0.1",
            tlsCaminhoCert: "unused",
            tlsCaminhoChave: "unused",
            tlsCaminhoCaCliente: "unused",
            dirCsrAtivacao: "unused",
            caminhoTokensAtivacao: caminhoTokens,
            validadeTokenAtivacaoSegundos: 60,
            prazoTransacaoMs: 5000,
        });
        await new Promise<void>((resolve) => servidorHttp.listen(0, "127.0.0.1", resolve));
        const endereco = servidorHttp.address();
        if (!endereco || typeof endereco === "string") throw new Error("o servidor HTTP não expôs porta");
        const tokens = new ArmazenamentoTokensAtivacao(caminhoTokens);
        const token = tokens.criar(3n, 60);
        const payload = ativacaoAssinada({
            idMedidor: 3,
            idDispositivo: "ESP-003",
            chavePublica: chavePublicaAtivacao,
            tokenAtivacao: token,
        });

        try {
            const resposta = await postarJsonSemTls(`http://127.0.0.1:${endereco.port}/ativacao`, payload);
            expect(resposta.codigo).toBe(400);
            expect(tokens.buscar(token)).toBeDefined();
        } finally {
            await new Promise<void>((resolve, reject) => servidorHttp.close((erro) => erro ? reject(erro) : resolve()));
        }
    });

    afterAll(async () => {
        if (servidor) await new Promise<void>((resolve, reject) => servidor.close((erro) => (erro ? reject(erro) : resolve())));
        if (servidorAtivacao) await new Promise<void>((resolve, reject) => servidorAtivacao.close((erro) => (erro ? reject(erro) : resolve())));
        if (dirCertificados) rmSync(dirCertificados, { recursive: true, force: true });
    });

    it("publica leitura normal e grava violacaoDetectada=false on-chain", async () => {
        const bloco = await clientePublico.getBlock();
        const payload = payloadAssinado({
            idMedidor: 1,
            idDispositivo: "ESP-001",
            sequencia: 1,
            timestamp: Number(bloco.timestamp) + 1,
            tensaoMv: 220400,
            correnteMa: 2310,
            potenciaAtivaMw: 498200000,
            energiaWh: 15432,
            fatorPotencia: 979,
            violacaoDetectada: false,
        });

        const resposta = await postarLeitura(`${urlServidor}/leituras`, payload);
        const corpo = await resposta.json<{ sucesso: boolean; hashTransacao?: string; erro?: string }>();
        expect(resposta.codigo).toBe(201);
        expect(corpo.sucesso).toBe(true);
        expect(corpo.hashTransacao).toMatch(/^0x[0-9a-fA-F]{64}$/);

        const recibo = await clientePublico.getTransactionReceipt({ hash: corpo.hashTransacao as Hex });
        const eventos = parseEventLogs({ abi: artefato.abi, logs: recibo.logs, eventName: "LeituraRegistrada" });
        expect(eventos).toHaveLength(1);
        expect((eventos[0] as { args: { sequencia: bigint } }).args.sequencia).toBe(1n);

        const leitura = await clientePublico.readContract({
            address: enderecoRegistro,
            abi: artefato.abi,
            functionName: "getUltimaLeitura",
            args: [1n],
        }) as { timestamp: bigint; tensaoMv: bigint; correnteMa: bigint; potenciaAtivaMw: bigint; energiaWh: bigint; fatorPotencia: number; sequencia: bigint; violacaoDetectada: boolean; hashDados: Hex };
        expect(leitura.timestamp).toBe(BigInt(payload.timestamp));
        expect(leitura.tensaoMv).toBe(220400n);
        expect(leitura.correnteMa).toBe(2310n);
        expect(leitura.potenciaAtivaMw).toBe(498200000n);
        expect(leitura.energiaWh).toBe(15432n);
        expect(leitura.fatorPotencia).toBe(979);
        expect(leitura.sequencia).toBe(1n);
        expect(leitura.violacaoDetectada).toBe(false);
        const hashEsperado = await clientePublico.readContract({
            address: enderecoRegistro,
            abi: artefato.abi,
            functionName: "calcularHashDados",
            args: [1n, BigInt(payload.timestamp), 220400n, 2310n, 498200000n, 15432n, 979, 1n, false],
        });
        expect(leitura.hashDados).toBe(hashEsperado);
    });

    it("recusa cliente que não confia na CA do Oracle", async () => {
        await expect(postarJson(`${urlServidor}/leituras`, { sonda: true }, certificadoCaNaoConfiavel, certificadosCliente.get("ESP-001"))).rejects.toThrow();
    });

    it("recusa no TLS identidade de cliente ausente, não confiável, vencida, desconhecida e malformada", async () => {
        await expect(postarJson(`${urlServidor}/leituras`, { sonda: true })).rejects.toThrow();
        await expect(postarJson(`${urlServidor}/leituras`, { sonda: true }, certificadoCa, certificadosCliente.get("wrong-ca"))).rejects.toThrow();
        await expect(postarJson(`${urlServidor}/leituras`, { sonda: true }, certificadoCa, certificadosCliente.get("expired"))).rejects.toThrow();

        const desconhecido = await postarJson(`${urlServidor}/leituras`, { sonda: true }, certificadoCa, certificadosCliente.get("ESP-999"));
        expect(desconhecido.codigo).toBe(422);
        expect((await desconhecido.json<{ erro: string }>()).erro).toContain("não está cadastrado");
        const malformado = await postarJson(`${urlServidor}/leituras`, { sonda: true }, certificadoCa, certificadosCliente.get("bad:value"));
        expect(malformado.codigo).toBe(422);
    });

    it("amarra a identidade do certificado ao payload e ainda exige Ed25519", async () => {
        const bloco = await clientePublico.getBlock();
        const payloadDispositivoDivergente = payloadAssinado({
            idMedidor: 2,
            idDispositivo: "ESP-002",
            sequencia: 1,
            timestamp: Number(bloco.timestamp),
            tensaoMv: 1,
            correnteMa: 1,
            potenciaAtivaMw: 1,
            energiaWh: 1,
            fatorPotencia: 1,
            violacaoDetectada: false,
        });
        const divergente = await postarLeitura(`${urlServidor}/leituras`, payloadDispositivoDivergente);
        expect(divergente.codigo).toBe(422);

        const assinaturaInvalida = payloadAssinado({
            idMedidor: 1,
            idDispositivo: "ESP-001",
            sequencia: 3,
            timestamp: Number(bloco.timestamp) + 1,
            tensaoMv: 1,
            correnteMa: 1,
            potenciaAtivaMw: 1,
            energiaWh: 1,
            fatorPotencia: 1,
            violacaoDetectada: true,
        }, chavesAtivacao);
        const invalido = await postarLeitura(`${urlServidor}/leituras`, assinaturaInvalida);
        expect(invalido.codigo).toBe(422);
    });

    it("publica a violação e registra os dois eventos", async () => {
        const bloco = await clientePublico.getBlock();
        const payload = payloadAssinado({
            idMedidor: 1,
            idDispositivo: "ESP-001",
            sequencia: 2,
            timestamp: Number(bloco.timestamp) + 2,
            tensaoMv: 220400,
            correnteMa: 2310,
            potenciaAtivaMw: 498200000,
            energiaWh: 15432,
            fatorPotencia: 979,
            violacaoDetectada: true,
        });

        const resposta = await postarLeitura(`${urlServidor}/leituras`, payload);
        const corpo = await resposta.json<{ sucesso: boolean; hashTransacao?: string }>();
        expect(resposta.codigo).toBe(201);
        expect(corpo.sucesso).toBe(true);

        const recibo = await clientePublico.getTransactionReceipt({ hash: corpo.hashTransacao as Hex });
        const eventosLeitura = parseEventLogs({ abi: artefato.abi, logs: recibo.logs, eventName: "LeituraRegistrada" });
        const eventosViolacao = parseEventLogs({ abi: artefato.abi, logs: recibo.logs, eventName: "ViolacaoDetectada" });
        expect(eventosLeitura).toHaveLength(1);
        expect((eventosLeitura[0] as { args: { violacaoDetectada: boolean } }).args.violacaoDetectada).toBe(true);
        expect(eventosViolacao).toHaveLength(1);

        const leitura = await clientePublico.readContract({
            address: enderecoRegistro,
            abi: artefato.abi,
            functionName: "getUltimaLeitura",
            args: [1n],
        }) as { sequencia: bigint; violacaoDetectada: boolean };
        expect(leitura.sequencia).toBe(2n);
        expect(leitura.violacaoDetectada).toBe(true);
    });

    it("recusa voltar ao normal depois que a trava de violação foi acionada", async () => {
        const bloco = await clientePublico.getBlock();
        const payload = payloadAssinado({
            idMedidor: 1,
            idDispositivo: "ESP-001",
            sequencia: 3,
            timestamp: Number(bloco.timestamp) + 3,
            tensaoMv: 220400,
            correnteMa: 2310,
            potenciaAtivaMw: 498200000,
            energiaWh: 15432,
            fatorPotencia: 979,
            violacaoDetectada: false,
        });

        const resposta = await postarLeitura(`${urlServidor}/leituras`, payload);
        // Um revert do contrato é rejeição definitiva deste payload (422), não um erro transitório a reenviar.
        expect(resposta.codigo).toBe(422);
        expect((await resposta.json<CorpoLeitura>()).erro).toContain("ViolacaoJaDetectada");

        const leitura = await clientePublico.readContract({
            address: enderecoRegistro,
            abi: artefato.abi,
            functionName: "getUltimaLeitura",
            args: [1n],
        }) as { sequencia: bigint; violacaoDetectada: boolean };
        expect(leitura.sequencia).toBe(2n);
        expect(leitura.violacaoDetectada).toBe(true);
    });

    it("recusa sem transação a leitura com idDispositivo fora do formato (B6)", async () => {
        const nonceAntes = await nonceOracle();
        const quantidadeAntes = await lerContrato<bigint>("getQuantidadeLeituras", [1n]);
        const resposta = await postarLeitura(`${urlServidor}/leituras`, payloadAssinado({ idMedidor: 1, idDispositivo: "-ESP-001", sequencia: 99, timestamp: 99, tensaoMv: 1, correnteMa: 1, potenciaAtivaMw: 1, energiaWh: 1, fatorPotencia: 1, violacaoDetectada: false }));
        expect(resposta.codigo).toBe(422);
        expect(await nonceOracle()).toBe(nonceAntes);
        expect(await lerContrato<bigint>("getQuantidadeLeituras", [1n])).toBe(quantidadeAntes);
    });

    it("recusa medidor desconhecido antes de enviar transação", async () => {
        const resposta = await postarLeitura(`${urlServidor}/leituras`, payloadAssinado({ idMedidor: 999, idDispositivo: "ESP-001", sequencia: 2, timestamp: 2, tensaoMv: 1, correnteMa: 1, potenciaAtivaMw: 1, energiaWh: 1, fatorPotencia: 1, violacaoDetectada: false }));
        expect(resposta.codigo).toBe(422);
    });

    it("recusa medidor inativo antes de enviar transação", async () => {
        const bloco = await clientePublico.getBlock();
        const resposta = await postarLeitura(`${urlServidor}/leituras`, payloadAssinado({ idMedidor: 2, idDispositivo: "ESP-002", sequencia: 1, timestamp: Number(bloco.timestamp), tensaoMv: 1, correnteMa: 1, potenciaAtivaMw: 1, energiaWh: 1, fatorPotencia: 1, violacaoDetectada: false }), "ESP-002");
        expect(resposta.codigo).toBe(422);
    });

    it("devolve erro da blockchain para sequência que não aumenta", async () => {
        const bloco = await clientePublico.getBlock();
        const resposta = await postarLeitura(`${urlServidor}/leituras`, payloadAssinado({ idMedidor: 1, idDispositivo: "ESP-001", sequencia: 1, timestamp: Number(bloco.timestamp), tensaoMv: 1, correnteMa: 1, potenciaAtivaMw: 1, energiaWh: 1, fatorPotencia: 1, violacaoDetectada: true }));
        expect(resposta.codigo).toBe(409);
    });

    it("grava uma transação por período e conserva a energia acumulada entre os resumos", async () => {
        const energias = [1000, 1180, 1180, 1420, 1700];
        const nonceAntes = await nonceOracle();

        for (const [indice, energiaWh] of energias.entries()) {
            await avancarDias(1);
            const payload = payloadPeriodico(indice + 1, await timestampChain(), energiaWh);
            const resposta = await postarLeitura(`${urlServidor}/leituras`, payload, idDispositivoPeriodico);
            const corpo = await resposta.json<CorpoLeitura>();
            expect(resposta.codigo, corpo.erro).toBe(201);
            expect(corpo.estado).toBe("registrada");
            payloadsPeriodicos.push(payload);

            expect(await lerContrato<bigint>("getQuantidadeLeituras", [idMedidorPeriodico])).toBe(BigInt(indice + 1));
            expect((await lerContrato<{ ultimaEnergiaWh: bigint }>("getMedidor", [idMedidorPeriodico])).ultimaEnergiaWh).toBe(BigInt(energiaWh));
        }

        // Exatamente uma transação do Oracle por período aceito.
        expect(await nonceOracle() - nonceAntes).toBe(energias.length);

        const resumos = await resumosPeriodicos();
        expect(resumos.map((resumo) => resumo.consumoWh)).toEqual([1000n, 180n, 0n, 240n, 280n]);
        for (let indice = 1; indice < resumos.length; indice++) {
            expect(resumos[indice].energiaAnteriorWh).toBe(resumos[indice - 1].energiaWh);
        }
        const total = resumos.reduce((soma, resumo) => soma + resumo.consumoWh, 0n);
        expect(total).toBe(1700n);
        expect(total - resumos[0].consumoWh).toBe(1700n - 1000n);
    });

    it("confirma pelo estado on-chain o reenvio exato do último resumo, mesmo num Oracle recém-iniciado", async () => {
        const reiniciado = criarServidorOracle(configOracle);
        await new Promise<void>((resolve) => reiniciado.listen(0, resolve));
        try {
            const endereco = reiniciado.address();
            if (!endereco || typeof endereco === "string") throw new Error("o Oracle reiniciado não expôs porta");
            const nonceAntes = await nonceOracle();

            const resposta = await postarLeitura(`https://127.0.0.1:${endereco.port}/leituras`, payloadsPeriodicos[4], idDispositivoPeriodico);
            const corpo = await resposta.json<CorpoLeitura>();
            expect(resposta.codigo).toBe(200);
            expect(corpo).toMatchObject({ sucesso: true, estado: "ja-registrada", hashTransacao: null });
            expect(await nonceOracle()).toBe(nonceAntes);
            expect(await lerContrato<bigint>("getQuantidadeLeituras", [idMedidorPeriodico])).toBe(5n);
        } finally {
            await new Promise<void>((resolve, reject) => reiniciado.close((erro) => (erro ? reject(erro) : resolve())));
        }
    });

    it("não trata como sucesso o reenvio antigo nem o reuso conflitante da sequência", async () => {
        const nonceAntes = await nonceOracle();

        const antiga = await postarLeitura(`${urlServidor}/leituras`, payloadsPeriodicos[2], idDispositivoPeriodico);
        expect(antiga.codigo).toBe(409);
        expect((await antiga.json<CorpoLeitura>()).erro).toContain("está atrás");

        const conflitante = payloadPeriodico(5, payloadsPeriodicos[4].timestamp, 1750);
        const conflito = await postarLeitura(`${urlServidor}/leituras`, conflitante, idDispositivoPeriodico);
        expect(conflito.codigo).toBe(409);
        expect((await conflito.json<CorpoLeitura>()).erro).toContain("conflito de sequência");

        expect(await nonceOracle()).toBe(nonceAntes);
        expect(await lerContrato<bigint>("getQuantidadeLeituras", [idMedidorPeriodico])).toBe(5n);
    });

    it("recusa contador de energia menor antes de enviar transação", async () => {
        await avancarDias(1);
        const nonceAntes = await nonceOracle();
        const resposta = await postarLeitura(`${urlServidor}/leituras`, payloadPeriodico(6, await timestampChain(), 1600), idDispositivoPeriodico);
        expect(resposta.codigo).toBe(409);
        expect((await resposta.json<CorpoLeitura>()).erro).toContain("contador de energia diminuiu");
        expect(await nonceOracle()).toBe(nonceAntes);
    });

    it("responde 504 quando a confirmação expira, nunca transmite duas vezes e confirma depois de minerada", async () => {
        const payload = payloadPeriodico(6, await timestampChain() + 1, 1950);
        const mineradasAntes = await nonceOracle("latest");
        await clienteTeste.setAutomine(false);
        try {
            const primeira = await postarLeitura(`${urlServidor}/leituras`, payload, idDispositivoPeriodico);
            expect(primeira.codigo).toBe(504);
            expect((await primeira.json<CorpoLeitura>()).erro).toContain("reenvie a mesma leitura");

            const reenvio = await postarLeitura(`${urlServidor}/leituras`, payload, idDispositivoPeriodico);
            expect(reenvio.codigo).toBe(504);
            // Uma transação no mempool, apesar de duas requisições.
            expect(await nonceOracle("pending") - mineradasAntes).toBe(1);

            await clienteTeste.mine({ blocks: 1 });
        } finally {
            await clienteTeste.setAutomine(true);
        }

        const aposMineracao = await postarLeitura(`${urlServidor}/leituras`, payload, idDispositivoPeriodico);
        const corpo = await aposMineracao.json<CorpoLeitura>();
        expect(aposMineracao.codigo).toBe(200);
        expect(corpo.estado).toBe("ja-registrada");
        expect(await nonceOracle("latest") - mineradasAntes).toBe(1);
        expect(await lerContrato<bigint>("getQuantidadeLeituras", [idMedidorPeriodico])).toBe(6n);
        payloadsPeriodicos.push(payload);
    });

    it("envia a violação na hora, no meio do período, como leitura extra e mantém a trava depois", async () => {
        const nonceAntes = await nonceOracle();
        const violacao = payloadPeriodico(7, await timestampChain() + 1, 1990, true);
        const resposta = await postarLeitura(`${urlServidor}/leituras`, violacao, idDispositivoPeriodico);
        const corpo = await resposta.json<CorpoLeitura>();
        expect(resposta.codigo, corpo.erro).toBe(201);

        const recibo = await clientePublico.getTransactionReceipt({ hash: corpo.hashTransacao as Hex });
        expect(parseEventLogs({ abi: artefato.abi, logs: recibo.logs, eventName: "ViolacaoDetectada" })).toHaveLength(1);

        await avancarDias(1);
        const proxima = await postarLeitura(`${urlServidor}/leituras`, payloadPeriodico(8, await timestampChain(), 2300, true), idDispositivoPeriodico);
        expect(proxima.codigo).toBe(201);

        const volta = await postarLeitura(`${urlServidor}/leituras`, payloadPeriodico(9, await timestampChain() + 1, 2400, false), idDispositivoPeriodico);
        expect(volta.codigo).toBe(422);
        expect((await volta.json<CorpoLeitura>()).erro).toContain("ViolacaoJaDetectada");
        expect(await nonceOracle() - nonceAntes).toBe(2);

        const resumos = await resumosPeriodicos();
        expect(resumos).toHaveLength(8);
        expect(resumos.at(-2)).toMatchObject({ energiaAnteriorWh: 1950n, energiaWh: 1990n, consumoWh: 40n, violacaoDetectada: true });
        const total = resumos.reduce((soma, resumo) => soma + resumo.consumoWh, 0n);
        expect(total).toBe((await lerContrato<{ ultimaEnergiaWh: bigint }>("getMedidor", [idMedidorPeriodico])).ultimaEnergiaWh);
        expect(total).toBe(2300n);
    });

    it("aceita leituras qualquer que seja a versão informativa do firmware", async () => {
        // A versão do firmware é só informativa: nem o contrato nem o Oracle a usam para recusar leituras.
        await escreverEEsperar({ address: enderecoRegistro, abi: artefato.abi, functionName: "setVersaoFirmware", args: [idMedidorPeriodico, 99_999n] });
        const payload = payloadPeriodico(9, await timestampChain() + 1, 2400, true);
        expect((await postarLeitura(`${urlServidor}/leituras`, payload, idDispositivoPeriodico)).codigo).toBe(201);
    });

    it("/config-dispositivo devolve só a trava de violação e ignora o corpo", async () => {
        type CorpoConfig = { sucesso: boolean; idMedidor: string; violacaoDetectada: boolean };
        const primeira = await postarLeitura(`${urlServidor}/config-dispositivo`, {});
        expect(primeira.codigo).toBe(200);
        expect(await primeira.json<CorpoConfig>()).toEqual({
            sucesso: true,
            idMedidor: "1",
            violacaoDetectada: true, // latch acionado no teste de violacao acima
        });

        // O corpo é descartado e nada é gravado on-chain.
        const nonceAntes = await nonceOracle();
        const qualquer = await postarLeitura(`${urlServidor}/config-dispositivo`, { campoQualquer: 1, outro: "ab".repeat(32) });
        expect(qualquer.codigo).toBe(200);
        expect(await qualquer.json<CorpoConfig>()).toEqual({ sucesso: true, idMedidor: "1", violacaoDetectada: true });
        expect(await nonceOracle()).toBe(nonceAntes);

        expect((await postarLeitura(`${urlServidor}/config-dispositivo`, {}, "ESP-999")).codigo).toBe(422);
        await expect(postarJson(`${urlServidor}/config-dispositivo`, {})).rejects.toThrow();
    });

    it("aceita leitura depois de a chain ficar ociosa por mais que o desvio de timestamp (sem bloco minerado)", async () => {
        // Anvil ocioso: o relógio avança, mas nenhum bloco é minerado, então o timestamp do último bloco fica defasado.
        await clienteTeste.increaseTime({ seconds: 3_600 });
        const ultimoBloco = Number((await clientePublico.getBlock()).timestamp);
        // O ESP-004 já acionou o latch de violacao num teste anterior, então violacaoDetectada continua true.
        const payload = payloadPeriodico(10, ultimoBloco + 3_600, 2600, true);
        const resposta = await postarLeitura(`${urlServidor}/leituras`, payload, idDispositivoPeriodico);
        expect(resposta.codigo).toBe(201);
    });

    it("cobra o período entre duas leituras diárias com o consumo exato", async () => {
        await escreverEEsperar({ address: enderecoRegistro, abi: artefato.abi, functionName: "setClienteMedidor", args: [idMedidorPeriodico, enderecoCliente] });
        await escreverEEsperar({ address: enderecoRegistro, abi: artefato.abi, functionName: "setTarifa", args: [100n] });
        const vencimento = BigInt(await timestampChain() + 7 * 86_400);
        await escreverEEsperar({ address: enderecoRegistro, abi: artefato.abi, functionName: "criarCobranca", args: [idMedidorPeriodico, 0n, 4n, vencimento] });

        const idsCobrancas = await lerContrato<bigint[]>("getIdsCobrancasDoMedidor", [idMedidorPeriodico]);
        const cobranca = await lerContrato<{ consumoWh: bigint; valorWei: bigint; inicioPeriodo: bigint; fimPeriodo: bigint }>("getCobranca", [idsCobrancas.at(-1)]);
        expect(cobranca.consumoWh).toBe(700n);
        expect(cobranca.valorWei).toBe(70_000n);
        expect(cobranca.inicioPeriodo).toBe(BigInt(payloadsPeriodicos[0].timestamp));
        expect(cobranca.fimPeriodo).toBe(BigInt(payloadsPeriodicos[4].timestamp));

        await expect(escreverEEsperar({ address: enderecoRegistro, abi: artefato.abi, functionName: "criarCobranca", args: [idMedidorPeriodico, 0n, 4n, vencimento] })).rejects.toThrow(/CobrancaJaExiste/);
    });

    it("informa ao dispositivo a trava liberada e aceita violacaoDetectada=false depois da regularização", async () => {
        type CorpoConfig = { violacaoDetectada: boolean };
        expect((await (await postarLeitura(`${urlServidor}/config-dispositivo`, {})).json<CorpoConfig>()).violacaoDetectada).toBe(true);
        await escreverEEsperar({ address: enderecoRegistro, abi: artefato.abi, functionName: "regularizarViolacao", args: [1n, "OS 123: lacre conferido"] });
        expect((await (await postarLeitura(`${urlServidor}/config-dispositivo`, {})).json<CorpoConfig>()).violacaoDetectada).toBe(false);

        const medidor = await lerContrato<{ ultimaSequencia: bigint; ultimoTimestamp: bigint; ultimaEnergiaWh: bigint }>("getMedidor", [1n]);
        const timestamp = Math.max(Number(medidor.ultimoTimestamp), await timestampChain()) + 1;
        const resposta = await postarLeitura(`${urlServidor}/leituras`, payloadAssinado({
            idMedidor: 1, idDispositivo: "ESP-001", sequencia: Number(medidor.ultimaSequencia) + 1, timestamp, tensaoMv: 220000, correnteMa: 1000,
            potenciaAtivaMw: 220000000, energiaWh: Number(medidor.ultimaEnergiaWh) + 10, fatorPotencia: 950, violacaoDetectada: false,
        }));
        expect(resposta.codigo).toBe(201);
        expect((await lerContrato<{ violacaoDetectada: boolean }>("getUltimaLeitura", [1n])).violacaoDetectada).toBe(false);
    });

    it("devolve erro de autorização depois que o Oracle é revogado", async () => {
        await escreverEEsperar({ address: enderecoRegistro, abi: artefato.abi, functionName: "revogarOracle", args: [oracle.address] });
        const bloco = await clientePublico.getBlock();
        const resposta = await postarLeitura(`${urlServidor}/leituras`, payloadAssinado({ idMedidor: 1, idDispositivo: "ESP-001", sequencia: 2, timestamp: Number(bloco.timestamp), tensaoMv: 1, correnteMa: 1, potenciaAtivaMw: 1, energiaWh: 1, fatorPotencia: 1, violacaoDetectada: true }));
        expect(resposta.codigo).toBe(502);
    });
});
