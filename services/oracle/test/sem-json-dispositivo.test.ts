import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function arquivosFonte(diretorio: string): string[] {
    return readdirSync(diretorio, { withFileTypes: true }).flatMap((entrada) => {
        const caminho = join(diretorio, entrada.name);
        return entrada.isDirectory() ? arquivosFonte(caminho) : [caminho];
    });
}

describe("fonte da identidade em produção", () => {
    it("não carrega um cadastro local de dispositivos", () => {
        const diretorioFonte = new URL("../src/", import.meta.url);
        const arquivos = arquivosFonte(diretorioFonte.pathname);
        const encontrados = arquivos.filter((caminho) =>
            /devices\.json|dispositivos\.json|ORACLE_DEVICE_REGISTRY_PATH|loadDeviceRegistry|carregarCadastroDispositivos/.test(readFileSync(caminho, "utf8")));
        expect(encontrados).toEqual([]);
    });
});
