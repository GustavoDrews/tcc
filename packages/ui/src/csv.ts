// Exportação "para Excel" em CSV, gerada no navegador a partir das linhas já carregadas (sem RPC nem transação).
// Formato do Excel em pt-BR: BOM UTF-8 (acentos), separador ";", decimal com vírgula, CRLF.

/** Decimal exato a partir de bigint: `units / 10^scale` (ex.: Wh → kWh com scale 3, wei → ETH com scale 18). */
export interface CsvDecimal {
  decimal: bigint;
  scale: number;
}

export type CsvValue = string | number | bigint | CsvDecimal | null | undefined;

export interface CsvColumn<Row> {
  header: string;
  value: (row: Row) => CsvValue;
}

export const csvDecimal = (decimal: bigint, scale: number): CsvDecimal => ({ decimal, scale });

// Texto que o Excel interpretaria como fórmula ganha um apóstrofo na frente (injeção de CSV).
const FORMULA_START = /^[=+\-@\t\r]/;

function decimalText({ decimal, scale }: CsvDecimal): string {
  const negative = decimal < 0n;
  const digits = (negative ? -decimal : decimal).toString().padStart(scale + 1, "0");
  const integer = digits.slice(0, digits.length - scale);
  // Mantém só os zeros finais necessários (ETH: 0,012798 em vez de 0,012798000000000000).
  const fraction = scale > 0 ? digits.slice(-scale).replace(/0+$/, "") : "";
  return `${negative ? "-" : ""}${integer}${fraction ? `,${fraction}` : ""}`;
}

function cell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  let text: string;
  if (typeof value === "bigint") text = value.toString();
  else if (typeof value === "number") text = String(value).replace(".", ",");
  else if (typeof value === "object") text = decimalText(value);
  else text = FORMULA_START.test(value) ? `'${value}` : value;
  return /[";\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv<Row>(rows: readonly Row[], columns: readonly CsvColumn<Row>[]): string {
  const lines = [columns.map((column) => cell(column.header)), ...rows.map((row) => columns.map((column) => cell(column.value(row))))];
  return `\uFEFF${lines.map((line) => line.join(";")).join("\r\n")}\r\n`;
}

/** Nome com a data local: `lumen-cobrancas-2026-10-22.csv`. */
export function csvFileName(base: string, now = new Date()): string {
  const pad = (value: number) => value.toString().padStart(2, "0");
  return `${base}-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.csv`;
}

export function downloadCsv(fileName: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
