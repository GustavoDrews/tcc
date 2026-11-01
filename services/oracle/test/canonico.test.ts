import { describe, expect, it } from "vitest";
import { hashCanonicoLeitura, textoCanonicoLeitura } from "../src/canonico.js";

function leitura(violacaoDetectada: boolean) {
    return {
        idMedidor: 1n,
        idDispositivo: "ESP32-001",
        sequencia: 1n,
        timestamp: 1791234567n,
        tensaoMv: 220000n,
        correnteMa: 1000n,
        potenciaAtivaMw: 220000000n,
        energiaWh: 1n,
        fatorPotencia: 1000,
        violacaoDetectada,
    };
}

describe("integridade canônica da violação", () => {
    it("muda o texto canônico e o SHA-256 quando a violação muda", () => {
        const normal = leitura(false);
        const detectada = leitura(true);

        expect(textoCanonicoLeitura(normal)).not.toBe(textoCanonicoLeitura(detectada));
        expect(hashCanonicoLeitura(normal)).not.toEqual(hashCanonicoLeitura(detectada));
    });

    it("segue o formato documentado em docs/protocol/esp32-oracle.md", () => {
        expect(textoCanonicoLeitura(leitura(false))).toBe([
            "versao=2",
            "idMedidor=1",
            "idDispositivo=ESP32-001",
            "sequencia=1",
            "timestamp=1791234567",
            "tensaoMv=220000",
            "correnteMa=1000",
            "potenciaAtivaMw=220000000",
            "energiaWh=1",
            "fatorPotencia=1000",
            "violacaoDetectada=false",
        ].join("\n"));
    });
});
