import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ArmazenamentoTokensAtivacao } from "../src/ativacao-tokens.js";

let diretorio: string;

afterEach(() => {
    if (diretorio) rmSync(diretorio, { recursive: true, force: true });
});

describe("armazenamento de tokens de ativação", () => {
    it("cria um token aleatório e grava só o hash com o vencimento", () => {
        diretorio = mkdtempSync(join(tmpdir(), "oracle-ativacao-"));
        const caminho = join(diretorio, "tokens.json");
        const tokens = new ArmazenamentoTokensAtivacao(caminho);
        const token = tokens.criar(1n, 60, 1_000_000);
        const gravado = readFileSync(caminho, "utf8");

        expect(token).toMatch(/^[0-9a-f]{64}$/);
        expect(gravado).not.toContain(token);
        expect(gravado).toContain('"idMedidor": "1"');
        expect(tokens.buscar(token, 1_000_000)).toEqual({ idMedidor: 1n, expiraEm: 1060 });
    });

    it("recusa token inválido, vencido e consumido, inclusive depois de recarregar", () => {
        diretorio = mkdtempSync(join(tmpdir(), "oracle-ativacao-"));
        const caminho = join(diretorio, "tokens.json");
        const tokens = new ArmazenamentoTokensAtivacao(caminho);
        const vencido = tokens.criar(1n, 1, 1_000_000);
        expect(tokens.buscar("invalido", 1_000_000)).toBeUndefined();
        expect(tokens.buscar(vencido, 1_001_000)).toBeUndefined();

        const valido = tokens.criar(1n, 60, 1_000_000);
        expect(new ArmazenamentoTokensAtivacao(caminho).buscar(valido, 1_000_000)?.idMedidor).toBe(1n);
        tokens.consumir(valido);
        expect(new ArmazenamentoTokensAtivacao(caminho).buscar(valido, 1_000_000)).toBeUndefined();
    });

    it("substitui o token ativo anterior do mesmo medidor", () => {
        diretorio = mkdtempSync(join(tmpdir(), "oracle-ativacao-"));
        const tokens = new ArmazenamentoTokensAtivacao(join(diretorio, "tokens.json"));
        const primeiro = tokens.criar(1n, 60);
        const segundo = tokens.criar(1n, 60);

        expect(tokens.buscar(primeiro)).toBeUndefined();
        expect(tokens.buscar(segundo)?.idMedidor).toBe(1n);
    });
});
