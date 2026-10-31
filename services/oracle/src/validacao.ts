import { stringToHex } from "viem";
import type { AtivacaoValidada, LeituraValidada } from "./tipos.js";

/** Payload ou identidade inválidos; o servidor responde 422 (recusa definitiva). */
export class ErroValidacao extends Error {
    constructor(mensagem: string) {
        super(mensagem);
        this.name = "ErroValidacao";
    }
}

// Os nomes fazem parte do protocolo com o firmware (docs/protocol).
const camposObrigatorios = [
    "idMedidor",
    "idDispositivo",
    "sequencia",
    "timestamp",
    "tensaoMv",
    "correnteMa",
    "potenciaAtivaMw",
    "energiaWh",
    "fatorPotencia",
    "violacaoDetectada",
    "assinatura",
] as const;

/** Aceita número seguro ou texto decimal; texto é o formato certo para o que passa de `Number.MAX_SAFE_INTEGER`. */
function lerInteiroSemSinal(valor: unknown, campo: string, opcoes: { positivo?: boolean } = {}): bigint {
    if (typeof valor === "number") {
        if (!Number.isSafeInteger(valor) || valor < 0) {
            throw new ErroValidacao(`${campo} precisa ser um inteiro seguro`);
        }
        valor = String(valor);
    }
    if (typeof valor !== "string" || !/^\d+$/.test(valor)) {
        throw new ErroValidacao(`${campo} precisa ser um inteiro decimal não negativo`);
    }

    const lido = BigInt(valor);
    if (opcoes.positivo && lido === 0n) {
        throw new ErroValidacao(`${campo} precisa ser maior que zero`);
    }
    return lido;
}

/**
 * 1 a 32 caracteres ASCII (letras, dígitos, `.`, `_`, `-`), começando por letra ou dígito. É o mesmo formato do URI
 * SAN `urn:tcc:dispositivo:<id>`, então quem passou pela ativação sempre consegue se autenticar nas leituras.
 */
export const PADRAO_ID_DISPOSITIVO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

/** Codifica em `bytes32`, igual ao cadastro on-chain. */
function codificarIdDispositivo(valor: unknown): { texto: string; bytes32: `0x${string}` } {
    if (typeof valor !== "string" || valor.length === 0 || valor.length > 32) {
        throw new ErroValidacao("idDispositivo precisa ter de 1 a 32 caracteres UTF-8");
    }
    if (!PADRAO_ID_DISPOSITIVO.test(valor)) {
        throw new ErroValidacao("idDispositivo só aceita letras, dígitos, '.', '_' ou '-', começando por letra ou dígito");
    }

    const codificado = new TextEncoder().encode(valor);
    if (codificado.length > 32) {
        throw new ErroValidacao("idDispositivo em UTF-8 precisa caber em 32 bytes");
    }

    return { texto: valor, bytes32: stringToHex(valor, { size: 32 }) };
}

/**
 * Valida o corpo de `POST /leituras`. Assinatura e estado on-chain ficam para depois, sob a trava do dispositivo.
 * @throws ErroValidacao com campo ausente, fora do formato ou do intervalo.
 */
export function validarPayloadLeitura(payload: unknown): LeituraValidada {
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        throw new ErroValidacao("o payload precisa ser um objeto JSON");
    }

    const entrada = payload as Record<string, unknown>;
    for (const campo of camposObrigatorios) {
        if (!(campo in entrada)) {
            throw new ErroValidacao(`campo ausente: ${campo}`);
        }
    }

    const idDispositivo = codificarIdDispositivo(entrada.idDispositivo);
    if (typeof entrada.fatorPotencia !== "number" || !Number.isInteger(entrada.fatorPotencia) || entrada.fatorPotencia < 0 || entrada.fatorPotencia > 1000) {
        throw new ErroValidacao("fatorPotencia precisa ser um inteiro de 0 a 1000");
    }
    if (typeof entrada.violacaoDetectada !== "boolean") {
        throw new ErroValidacao("violacaoDetectada precisa ser booleano");
    }
    if (typeof entrada.assinatura !== "string") {
        throw new ErroValidacao("assinatura precisa ser texto hex");
    }

    return {
        idMedidor: lerInteiroSemSinal(entrada.idMedidor, "idMedidor", { positivo: true }),
        idDispositivo: idDispositivo.texto,
        idDispositivoBytes32: idDispositivo.bytes32,
        sequencia: lerInteiroSemSinal(entrada.sequencia, "sequencia", { positivo: true }),
        timestamp: lerInteiroSemSinal(entrada.timestamp, "timestamp", { positivo: true }),
        tensaoMv: lerInteiroSemSinal(entrada.tensaoMv, "tensaoMv"),
        correnteMa: lerInteiroSemSinal(entrada.correnteMa, "correnteMa"),
        potenciaAtivaMw: lerInteiroSemSinal(entrada.potenciaAtivaMw, "potenciaAtivaMw"),
        energiaWh: lerInteiroSemSinal(entrada.energiaWh, "energiaWh"),
        fatorPotencia: entrada.fatorPotencia,
        violacaoDetectada: entrada.violacaoDetectada,
        assinatura: entrada.assinatura as string,
    };
}

/**
 * Valida o corpo de `POST /ativacao`. Recusa qualquer campo de chave privada e CSR que traga material privado.
 * @throws ErroValidacao com campo ausente ou fora do formato.
 */
export function validarPayloadAtivacao(payload: unknown): AtivacaoValidada {
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        throw new ErroValidacao("o payload precisa ser um objeto JSON");
    }

    const entrada = payload as Record<string, unknown>;
    for (const campo of ["chavePrivada", "privateKey"]) {
        if (campo in entrada) throw new ErroValidacao(`${campo} não é aceito`);
    }
    for (const campo of ["idDispositivo", "idMedidor", "chavePublica", "tokenAtivacao", "prova", "csrTls"]) {
        if (!(campo in entrada)) throw new ErroValidacao(`campo ausente: ${campo}`);
    }

    const idDispositivo = codificarIdDispositivo(entrada.idDispositivo);
    const idMedidor = lerInteiroSemSinal(entrada.idMedidor, "idMedidor", { positivo: true });
    if (typeof entrada.chavePublica !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(entrada.chavePublica)) {
        throw new ErroValidacao("chavePublica precisa ser hex de 32 bytes com prefixo 0x");
    }
    if (typeof entrada.tokenAtivacao !== "string" || !/^[0-9a-fA-F]{64}$/.test(entrada.tokenAtivacao)) {
        throw new ErroValidacao("tokenAtivacao precisa ser hex de 32 bytes");
    }
    if (typeof entrada.prova !== "string" || !/^0x[0-9a-fA-F]{128}$/.test(entrada.prova)) {
        throw new ErroValidacao("prova precisa ser uma assinatura de 64 bytes com prefixo 0x");
    }
    if (typeof entrada.csrTls !== "string"
        || entrada.csrTls.length > 8192
        || !entrada.csrTls.startsWith("-----BEGIN CERTIFICATE REQUEST-----")
        || !entrada.csrTls.includes("-----END CERTIFICATE REQUEST-----")
        || entrada.csrTls.includes("PRIVATE KEY")) {
        throw new ErroValidacao("csrTls precisa ser um pedido de certificado PEM público");
    }

    return {
        idMedidor,
        idDispositivo: idDispositivo.texto,
        idDispositivoBytes32: idDispositivo.bytes32,
        chavePublica: entrada.chavePublica as `0x${string}`,
        tokenAtivacao: entrada.tokenAtivacao,
        prova: entrada.prova,
        csrTls: entrada.csrTls,
    };
}
