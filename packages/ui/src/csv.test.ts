import { describe, expect, it } from "vitest";
import { csvDecimal, csvFileName, toCsv, type CsvColumn } from "./csv";

type Row = { name: string; wh: bigint; wei: bigint; note?: string | null };
const columns: CsvColumn<Row>[] = [
  { header: "Nome", value: (row) => row.name },
  { header: "Consumo (kWh)", value: (row) => csvDecimal(row.wh, 3) },
  { header: "Valor (ETH)", value: (row) => csvDecimal(row.wei, 18) },
  { header: "Valor (wei)", value: (row) => row.wei },
  { header: "Obs.", value: (row) => row.note }
];

describe("CSV compatível com Excel", () => {
  it("BOM UTF-8, separador ';', CRLF e acentos preservados", () => {
    const csv = toCsv([{ name: "Medição", wh: 1_880_000n, wei: 12_798_000_000_000_000n }], columns);
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv.slice(1)).toBe("Nome;Consumo (kWh);Valor (ETH);Valor (wei);Obs.\r\nMedição;1880;0,012798;12798000000000000;\r\n");
  });

  it("decimais exatos a partir de bigint, inclusive valores acima de 2^53", () => {
    const csv = toCsv([{ name: "a", wh: 1_234n, wei: 2n ** 70n + 1n }], columns);
    const fields = csv.trim().split("\r\n")[1].split(";");
    expect(fields[1]).toBe("1,234");
    expect(fields[2]).toBe("1180,591620717411303425");
    expect(fields[3]).toBe((2n ** 70n + 1n).toString());
    expect(toCsv([{ name: "b", wh: 5n, wei: 0n }], columns).split("\r\n")[1]).toBe("b;0,005;0;0;");
  });

  it("aspas para ';', aspas e quebras de linha; protege contra fórmulas", () => {
    const rows = [
      { name: 'Nota "A"; B', wh: 0n, wei: 0n, note: "linha 1\nlinha 2" },
      { name: "=HYPERLINK(\"x\")", wh: 0n, wei: 0n, note: "+1" },
      { name: "-5", wh: 0n, wei: 0n, note: "@soma" }
    ];
    const lines = toCsv(rows, columns).slice(1).split("\r\n");
    expect(lines[1]).toBe('"Nota ""A""; B";0;0;0;"linha 1\nlinha 2"');
    expect(lines[2].startsWith("\"'=HYPERLINK(\"\"x\"\")\";")).toBe(true);
    expect(lines[2].endsWith(";'+1")).toBe(true);
    expect(lines[3]).toBe("'-5;0;0;0;'@soma");
  });

  it("nome do arquivo com a data local", () => {
    expect(csvFileName("lumen-cobrancas", new Date(2026, 9, 22, 23, 50))).toBe("lumen-cobrancas-2026-10-22.csv");
  });
});
