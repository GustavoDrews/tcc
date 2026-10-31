import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Só o SHA-256 do token é gravado; o token em claro aparece uma vez, na CLI.
interface TokenAtivacaoGravado {
    hashToken: string;
    idMedidor: string;
    expiraEm: number;
}

export interface TokenAtivacao {
    idMedidor: bigint;
    expiraEm: number;
}

/**
 * Tokens de ativação de uso único num arquivo JSON (0600). Cada operação relê o arquivo para a CLI e o servidor
 * verem o mesmo estado; escritas simultâneas dos dois não são coordenadas, e a última vence.
 */
export class ArmazenamentoTokensAtivacao {
    constructor(private readonly caminho: string) {
        this.carregar();
    }

    /** Cria um token para o medidor, substituindo o anterior dele e descartando os vencidos. */
    criar(idMedidor: bigint, validadeSegundos: number, agora = Date.now()): string {
        if (idMedidor <= 0n) throw new Error("idMedidor precisa ser positivo");
        if (!Number.isSafeInteger(validadeSegundos) || validadeSegundos < 1) {
            throw new Error("a validade do token precisa ser um inteiro positivo");
        }

        const token = randomBytes(32).toString("hex");
        const agoraSegundos = Math.floor(agora / 1000);
        const expiraEm = agoraSegundos + validadeSegundos;
        if (!Number.isSafeInteger(expiraEm)) throw new Error("vencimento do token fora do intervalo");
        const registros = this.carregar().filter((registro) => registro.idMedidor !== idMedidor.toString() && registro.expiraEm > agoraSegundos);
        registros.push({
            hashToken: hashToken(token),
            idMedidor: idMedidor.toString(),
            expiraEm,
        });
        this.gravar(registros);
        return token;
    }

    /** Comparação em tempo constante; `undefined` se não existir ou já venceu. */
    buscar(token: string, agora = Date.now()): TokenAtivacao | undefined {
        const hash = Buffer.from(hashToken(token), "hex");
        const agoraSegundos = Math.floor(agora / 1000);
        const registro = this.carregar().find((candidato) => {
            const gravado = Buffer.from(candidato.hashToken, "hex");
            return gravado.length === hash.length && timingSafeEqual(gravado, hash);
        });
        if (!registro || registro.expiraEm <= agoraSegundos) return undefined;
        return { idMedidor: BigInt(registro.idMedidor), expiraEm: registro.expiraEm };
    }

    /** Remove o token depois de uma ativação bem-sucedida. */
    consumir(token: string): void {
        const hash = Buffer.from(hashToken(token), "hex");
        const registros = this.carregar().filter((registro) => {
            const gravado = Buffer.from(registro.hashToken, "hex");
            return gravado.length !== hash.length || !timingSafeEqual(gravado, hash);
        });
        this.gravar(registros);
    }

    private carregar(): TokenAtivacaoGravado[] {
        if (!existsSync(this.caminho)) return [];
        const valor: unknown = JSON.parse(readFileSync(this.caminho, "utf8"));
        if (!Array.isArray(valor)) throw new Error("o arquivo de tokens de ativação precisa ser um array JSON");
        for (const registro of valor) {
            if (registro === null || typeof registro !== "object"
                || typeof registro.hashToken !== "string" || !/^[0-9a-f]{64}$/.test(registro.hashToken)
                || typeof registro.idMedidor !== "string" || !/^\d+$/.test(registro.idMedidor)
                || !Number.isSafeInteger(registro.expiraEm)) {
                throw new Error("o arquivo de tokens de ativação tem um registro inválido");
            }
        }
        return valor as TokenAtivacaoGravado[];
    }

    private gravar(registros: TokenAtivacaoGravado[]): void {
        const diretorio = dirname(this.caminho);
        mkdirSync(diretorio, { recursive: true, mode: 0o700 });
        chmodSync(diretorio, 0o700);
        const caminhoTemporario = `${this.caminho}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
        writeFileSync(caminhoTemporario, `${JSON.stringify(registros, null, 2)}\n`, { mode: 0o600, flag: "wx" });
        chmodSync(caminhoTemporario, 0o600);
        renameSync(caminhoTemporario, this.caminho);
    }
}

function hashToken(token: string): string {
    return createHash("sha256").update(token, "utf8").digest("hex");
}
