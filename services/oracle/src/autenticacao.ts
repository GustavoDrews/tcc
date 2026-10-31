import { createPublicKey, verify } from "node:crypto";
import { hashCanonicoLeitura } from "./canonico.js";
import type { LeituraValidada } from "./tipos.js";
import { ErroValidacao } from "./validacao.js";

// Prefixo DER SubjectPublicKeyInfo do Ed25519, para o node:crypto aceitar a chave crua de 32 bytes.
const prefixoSpkiEd25519 = Buffer.from("302a300506032b6570032100", "hex");

function decodificarHex(valor: string, campo: string, bytesEsperados: number): Buffer {
    if (!/^0x[0-9a-fA-F]+$/.test(valor) || valor.length !== 2 + bytesEsperados * 2) {
        throw new ErroValidacao(`${campo} deve ser hex de ${bytesEsperados} bytes com prefixo 0x`);
    }
    return Buffer.from(valor.slice(2), "hex");
}

function objetoChavePublica(chavePublica: string): ReturnType<typeof createPublicKey> {
    const crua = decodificarHex(chavePublica, "chavePublica", 32);
    return createPublicKey({
        key: Buffer.concat([prefixoSpkiEd25519, crua]),
        format: "der",
        type: "spki",
    });
}

/**
 * @param mensagemErro Texto do `ErroValidacao` quando a assinatura não confere (os testes comparam).
 * @throws ErroValidacao com chave ou assinatura malformadas, ou assinatura inválida.
 */
export function verificarAssinaturaEd25519(chavePublica: string, mensagem: Uint8Array, assinaturaHex: string, mensagemErro: string): void {
    const assinatura = decodificarHex(assinaturaHex, "assinatura", 64);
    const valida = verify(null, mensagem, objetoChavePublica(chavePublica), assinatura);
    if (!valida) throw new ErroValidacao(mensagemErro);
}

export function verificarAssinaturaDispositivo(leitura: LeituraValidada, chavePublica: string): void {
    verificarAssinaturaEd25519(chavePublica, hashCanonicoLeitura(leitura), leitura.assinatura, "assinatura do dispositivo inválida");
}
