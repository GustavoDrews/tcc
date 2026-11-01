import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { textoCanonicoAtivacao, verificarProvaAtivacao } from "../src/ativacao.js";
import { ErroValidacao, validarPayloadAtivacao } from "../src/validacao.js";

const chaves = generateKeyPairSync("ed25519");
const chavePublicaDer = chaves.publicKey.export({ format: "der", type: "spki" });
const chavePublica = `0x${chavePublicaDer.subarray(-32).toString("hex")}`;

function payload() {
    return {
        idMedidor: 1,
        idDispositivo: "ESP32-001",
        chavePublica,
        tokenAtivacao: "ab".repeat(32),
        csrTls: "-----BEGIN CERTIFICATE REQUEST-----\npublic csr bytes\n-----END CERTIFICATE REQUEST-----",
    };
}

function payloadAssinado() {
    const entrada = payload();
    const ativacao = validarPayloadAtivacao({ ...entrada, prova: `0x${"00".repeat(64)}` });
    const hash = createHash("sha256").update(textoCanonicoAtivacao(ativacao), "utf8").digest();
    const prova = sign(null, hash, chaves.privateKey).toString("hex");
    return { ...entrada, prova: `0x${prova}` };
}

describe("payload de ativação", () => {
    it("valida o payload e confere a prova sobre o texto com separação de domínio", () => {
        const validada = validarPayloadAtivacao(payloadAssinado());
        expect(textoCanonicoAtivacao(validada)).toContain("tcc-ativacao-v1");
        expect(() => verificarProvaAtivacao(validada)).not.toThrow();
    });

    it("amarra o hash do CSR à prova Ed25519", () => {
        const validada = validarPayloadAtivacao(payloadAssinado());
        expect(() => verificarProvaAtivacao({
            ...validada,
            csrTls: `${validada.csrTls}\nalterado`,
        })).toThrow("prova de ativação inválida");
    });

    it("recusa chave privada, chave malformada e prova inválida", () => {
        const prova = `0x${"00".repeat(64)}`;
        expect(() => validarPayloadAtivacao({ ...payload(), chavePrivada: "segredo", prova })).toThrow("chavePrivada");
        expect(() => validarPayloadAtivacao({ ...payload(), privateKey: "segredo", prova })).toThrow("privateKey");
        expect(() => validarPayloadAtivacao({ ...payload(), chavePublica: "0x1234", prova })).toThrow("chavePublica");
        expect(() => validarPayloadAtivacao({ ...payload(), csrTls: "-----BEGIN PRIVATE KEY-----", prova })).toThrow("csrTls");
        const invalida = validarPayloadAtivacao({ ...payload(), prova });
        expect(() => verificarProvaAtivacao(invalida)).toThrow(ErroValidacao);
    });
});
