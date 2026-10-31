import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verificarAssinaturaDispositivo } from "../src/autenticacao.js";
import { hashCanonicoLeitura } from "../src/canonico.js";
import type { LeituraValidada } from "../src/tipos.js";

const chaves = generateKeyPairSync("ed25519");
const chavePublicaDer = chaves.publicKey.export({ format: "der", type: "spki" });
const chavePublica = `0x${chavePublicaDer.subarray(-32).toString("hex")}`;

function leitura(): LeituraValidada {
    const valor = {
        idMedidor: 1n,
        idDispositivo: "ESP32-001",
        idDispositivoBytes32: "0x45535033322d3030310000000000000000000000000000000000000000000000" as `0x${string}`,
        sequencia: 1n,
        timestamp: 1791234567n,
        tensaoMv: 220000n,
        correnteMa: 1000n,
        potenciaAtivaMw: 220000000n,
        energiaWh: 1n,
        fatorPotencia: 1000,
        violacaoDetectada: false,
    };
    return {
        ...valor,
        assinatura: `0x${sign(null, hashCanonicoLeitura(valor), chaves.privateKey).toString("hex")}`,
    };
}

describe("autenticação do dispositivo", () => {
    it("aceita uma assinatura Ed25519 válida", () => {
        expect(() => verificarAssinaturaDispositivo(leitura(), chavePublica)).not.toThrow();
    });

    it("recusa um campo assinado alterado", () => {
        const alterada = { ...leitura(), correnteMa: 1001n };
        expect(() => verificarAssinaturaDispositivo(alterada, chavePublica)).toThrow("assinatura do dispositivo inválida");
    });

    it("recusa mudança de violação sem assinatura nova", () => {
        const alterada = { ...leitura(), violacaoDetectada: true };
        expect(() => verificarAssinaturaDispositivo(alterada, chavePublica)).toThrow("assinatura do dispositivo inválida");
    });

    it("recusa uma leitura com violação trocada de volta para normal", () => {
        const detectada = leitura();
        detectada.violacaoDetectada = true;
        detectada.assinatura = `0x${sign(null, hashCanonicoLeitura(detectada), chaves.privateKey).toString("hex")}`;
        const alterada = { ...detectada, violacaoDetectada: false };
        expect(() => verificarAssinaturaDispositivo(alterada, chavePublica)).toThrow("assinatura do dispositivo inválida");
    });

    it("gera assinaturas diferentes para leitura normal e com violação", () => {
        const normal = leitura();
        const detectada = { ...normal, violacaoDetectada: true };

        const assinaturaNormal = sign(null, hashCanonicoLeitura(normal), chaves.privateKey);
        const assinaturaDetectada = sign(null, hashCanonicoLeitura(detectada), chaves.privateKey);

        expect(assinaturaNormal).not.toEqual(assinaturaDetectada);
    });
});
