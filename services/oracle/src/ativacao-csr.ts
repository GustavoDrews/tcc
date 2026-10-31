import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AtivacaoValidada } from "./tipos.js";
import { ErroValidacao } from "./validacao.js";

/**
 * Confere a autoassinatura do CSR com `openssl req -verify` e exige um único URI SAN
 * `urn:tcc:dispositivo:<id>`. O certificado é emitido offline por `scripts/assinar-csr-cliente.sh`.
 * @throws ErroValidacao se o CSR for inválido ou identificar outro dispositivo.
 */
export function verificarCsrAtivacao(ativacao: AtivacaoValidada): void {
    let detalhes: string;
    try {
        detalhes = execFileSync(
            "openssl",
            ["req", "-noout", "-verify", "-text"],
            { input: ativacao.csrTls, encoding: "utf8", maxBuffer: 16 * 1024 },
        );
    } catch {
        throw new ErroValidacao("assinatura ou formato do csrTls inválido");
    }

    const sansUri = [...detalhes.matchAll(/URI:([^,\s]+)/g)].map((encontrado) => encontrado[1]);
    if (sansUri.length !== 1 || sansUri[0] !== `urn:tcc:dispositivo:${ativacao.idDispositivo}`) {
        throw new ErroValidacao("o URI SAN do csrTls precisa identificar o dispositivo da ativação");
    }
}

/**
 * Grava o CSR em `<diretorio>/medidor-<id>.csr` (0600) por arquivo temporário e rename atômico.
 * @returns Caminho gravado.
 */
export function gravarCsrAtivacao(diretorio: string, ativacao: AtivacaoValidada): string {
    mkdirSync(diretorio, { recursive: true, mode: 0o700 });
    chmodSync(diretorio, 0o700);
    const caminho = join(diretorio, `medidor-${ativacao.idMedidor}.csr`);
    const caminhoTemporario = `${caminho}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
    writeFileSync(caminhoTemporario, ativacao.csrTls, { mode: 0o600, flag: "wx" });
    chmodSync(caminhoTemporario, 0o600);
    renameSync(caminhoTemporario, caminho);
    return caminho;
}
