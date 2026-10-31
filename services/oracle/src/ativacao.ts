import { createHash } from "node:crypto";
import { verificarAssinaturaEd25519 } from "./autenticacao.js";
import type { AtivacaoValidada } from "./tipos.js";

/**
 * Texto canônico da ativação (`tcc-ativacao-v1`), que o dispositivo assina para provar que tem a chave. O SHA-256
 * do CSR entra no texto e amarra a chave Ed25519 ao pedido de certificado TLS.
 */
export function textoCanonicoAtivacao(ativacao: Pick<AtivacaoValidada, "idMedidor" | "idDispositivo" | "chavePublica" | "tokenAtivacao" | "csrTls">): string {
    const csrTlsSha256 = createHash("sha256").update(ativacao.csrTls, "utf8").digest("hex");
    return [
        "tcc-ativacao-v1",
        `idMedidor=${ativacao.idMedidor}`,
        `idDispositivo=${ativacao.idDispositivo}`,
        `chavePublica=${ativacao.chavePublica.toLowerCase()}`,
        `tokenAtivacao=${ativacao.tokenAtivacao.toLowerCase()}`,
        `csrTlsSha256=${csrTlsSha256}`,
    ].join("\n");
}

/** @throws ErroValidacao se a prova Ed25519 não conferir. */
export function verificarProvaAtivacao(ativacao: AtivacaoValidada): void {
    const hash = createHash("sha256").update(textoCanonicoAtivacao(ativacao), "utf8").digest();
    verificarAssinaturaEd25519(ativacao.chavePublica, hash, ativacao.prova, "prova de ativação inválida");
}
