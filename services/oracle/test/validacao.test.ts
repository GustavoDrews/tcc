import { describe, expect, it } from "vitest";
import {
    ErroValidacao,
    validarPayloadAtivacao,
    validarPayloadLeitura,
} from "../src/validacao.js";

const payloadValido = {
    idMedidor: 1,
    idDispositivo: "ESP-001",
    sequencia: 15,
    timestamp: 1791234567,
    tensaoMv: 220000,
    correnteMa: 1250,
    potenciaAtivaMw: 270000,
    energiaWh: 12543,
    fatorPotencia: 981,
    violacaoDetectada: false,
    assinatura: `0x${"00".repeat(64)}`,
};

describe("validarPayloadLeitura", () => {
    it("aceita números JSON seguros e converte os inteiros para bigint", () => {
        const leitura = validarPayloadLeitura(payloadValido);

        expect(leitura.idMedidor).toBe(1n);
        expect(leitura.sequencia).toBe(15n);
        expect(leitura.idDispositivoBytes32).toBe(
            "0x4553502d30303100000000000000000000000000000000000000000000000000",
        );
    });

    it("aceita texto decimal para valores uint256", () => {
        const leitura = validarPayloadLeitura({
            ...payloadValido,
            idMedidor: "1",
            sequencia: "9007199254740993",
        });

        expect(leitura.sequencia).toBe(9007199254740993n);
    });

    it("recusa números JSON acima do limite seguro", () => {
        expect(() =>
            validarPayloadLeitura({ ...payloadValido, sequencia: Number.MAX_SAFE_INTEGER + 1 }),
        ).toThrow("inteiro seguro");
    });

    it("recusa fator de potência e violação com tipo errado", () => {
        expect(() => validarPayloadLeitura({ ...payloadValido, fatorPotencia: 1001 })).toThrow(
            "fatorPotencia",
        );
        expect(() => validarPayloadLeitura({ ...payloadValido, violacaoDetectada: "false" })).toThrow(
            "violacaoDetectada",
        );
    });

    it("recusa campo ausente e valor negativo", () => {
        const { sequencia: _sequencia, ...semSequencia } = payloadValido;
        expect(() => validarPayloadLeitura(semSequencia)).toThrow("sequencia");
        expect(() => validarPayloadLeitura({ ...payloadValido, energiaWh: -1 })).toThrow(
            "energiaWh",
        );
    });

    it("recusa idDispositivo que não cabe em bytes32", () => {
        expect(() =>
            validarPayloadLeitura({ ...payloadValido, idDispositivo: "a".repeat(33) }),
        ).toThrow(ErroValidacao);
    });
});

// Mesma lista de apps/distributor/src/meters/meters.test.ts: Oracle e Distributor usam o mesmo formato.
const idsValidos = ["ESP32-001", "a.b_c-1", "A".repeat(32)];
const idsInvalidos = ["", "A".repeat(33), "ESP 001", "medidor-ç", "-ESP", ".ESP", "_ESP"];

const payloadAtivacao = {
    idMedidor: 1,
    chavePublica: `0x${"11".repeat(32)}`,
    tokenAtivacao: "ab".repeat(32),
    prova: `0x${"00".repeat(64)}`,
    csrTls: "-----BEGIN CERTIFICATE REQUEST-----\npublic csr bytes\n-----END CERTIFICATE REQUEST-----",
};

describe("formato do idDispositivo (B6)", () => {
    it.each(idsValidos)("aceita %s nas leituras e na ativação", (idDispositivo) => {
        expect(validarPayloadLeitura({ ...payloadValido, idDispositivo }).idDispositivo).toBe(idDispositivo);
        expect(validarPayloadAtivacao({ ...payloadAtivacao, idDispositivo }).idDispositivo).toBe(idDispositivo);
    });

    it.each(idsInvalidos)("recusa %j nas leituras e na ativação", (idDispositivo) => {
        expect(() => validarPayloadLeitura({ ...payloadValido, idDispositivo })).toThrow(ErroValidacao);
        expect(() => validarPayloadAtivacao({ ...payloadAtivacao, idDispositivo })).toThrow(ErroValidacao);
    });
});
