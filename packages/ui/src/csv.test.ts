import { describe, expect, it } from "vitest";
import { decimalCsv, nomeArquivoCsv, paraCsv, type ColunaCsv } from "./csv";

type Linha = { nome: string; wh: bigint; wei: bigint; nota?: string | null };
const colunas: ColunaCsv<Linha>[] = [
  { cabecalho: "Nome", value: (linha) => linha.nome },
  { cabecalho: "Consumo (kWh)", value: (linha) => decimalCsv(linha.wh, 3) },
  { cabecalho: "Valor (ETH)", value: (linha) => decimalCsv(linha.wei, 18) },
  { cabecalho: "Valor (wei)", value: (linha) => linha.wei },
  { cabecalho: "Obs.", value: (linha) => linha.nota }
];

describe("CSV compatível com Excel", () => {
  it("BOM UTF-8, separador ';', CRLF e acentos preservados", () => {
    const csv = paraCsv([{ nome: "Medição", wh: 1_880_000n, wei: 12_798_000_000_000_000n }], colunas);
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv.slice(1)).toBe("Nome;Consumo (kWh);Valor (ETH);Valor (wei);Obs.\r\nMedição;1880;0,012798;12798000000000000;\r\n");
  });

  it("decimais exatos a partir de bigint, inclusive valores acima de 2^53", () => {
    const csv = paraCsv([{ nome: "a", wh: 1_234n, wei: 2n ** 70n + 1n }], colunas);
    const campos = csv.trim().split("\r\n")[1].split(";");
    expect(campos[1]).toBe("1,234");
    expect(campos[2]).toBe("1180,591620717411303425");
    expect(campos[3]).toBe((2n ** 70n + 1n).toString());
    expect(paraCsv([{ nome: "b", wh: 5n, wei: 0n }], colunas).split("\r\n")[1]).toBe("b;0,005;0;0;");
  });

  it("aspas para ';', aspas e quebras de linha; protege contra fórmulas", () => {
    const linhas = [
      { nome: 'Nota "A"; B', wh: 0n, wei: 0n, nota: "linha 1\nlinha 2" },
      { nome: "=HYPERLINK(\"x\")", wh: 0n, wei: 0n, nota: "+1" },
      { nome: "-5", wh: 0n, wei: 0n, nota: "@soma" }
    ];
    const linhasTexto = paraCsv(linhas, colunas).slice(1).split("\r\n");
    expect(linhasTexto[1]).toBe('"Nota ""A""; B";0;0;0;"linha 1\nlinha 2"');
    expect(linhasTexto[2].startsWith("\"'=HYPERLINK(\"\"x\"\")\";")).toBe(true);
    expect(linhasTexto[2].endsWith(";'+1")).toBe(true);
    expect(linhasTexto[3]).toBe("'-5;0;0;0;'@soma");
  });

  it("nome do arquivo com a data local", () => {
    expect(nomeArquivoCsv("lumen-cobrancas", new Date(2026, 9, 22, 23, 50))).toBe("lumen-cobrancas-2026-10-22.csv");
  });
});
