import { createHash } from "node:crypto";
import type { LeituraValidada } from "./tipos.js";

// Tem que bater com firmware/esp32/src/protocolo.cpp.
export const versaoProtocolo = 2;

type CamposAssinados = Pick<LeituraValidada, "idMedidor" | "idDispositivo" | "sequencia" | "timestamp" | "tensaoMv" | "correnteMa" | "potenciaAtivaMw" | "energiaWh" | "fatorPotencia" | "violacaoDetectada">;

/**
 * Texto canônico da leitura: um `nome=valor` por linha, separados por `\n`. Ordem, nomes e formato decimal são o
 * acordo com o firmware; mudar qualquer um invalida as assinaturas (`docs/protocol/esp32-oracle.md`).
 */
export function textoCanonicoLeitura(leitura: CamposAssinados): string {
    return [
        `versao=${versaoProtocolo}`,
        `idMedidor=${leitura.idMedidor}`,
        `idDispositivo=${leitura.idDispositivo}`,
        `sequencia=${leitura.sequencia}`,
        `timestamp=${leitura.timestamp}`,
        `tensaoMv=${leitura.tensaoMv}`,
        `correnteMa=${leitura.correnteMa}`,
        `potenciaAtivaMw=${leitura.potenciaAtivaMw}`,
        `energiaWh=${leitura.energiaWh}`,
        `fatorPotencia=${leitura.fatorPotencia}`,
        `violacaoDetectada=${leitura.violacaoDetectada ? "true" : "false"}`,
    ].join("\n");
}

/** SHA-256 do texto canônico, que é o que o ESP32 assina com Ed25519. */
export function hashCanonicoLeitura(leitura: CamposAssinados): Buffer {
    return createHash("sha256").update(Buffer.from(textoCanonicoLeitura(leitura), "utf8")).digest();
}
