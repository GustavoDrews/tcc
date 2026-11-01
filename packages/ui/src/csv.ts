// Exportação "para Excel" em CSV, gerada no navegador a partir das linhas já carregadas (sem RPC nem transação).
// Formato do Excel em pt-BR: BOM UTF-8 (acentos), separador ";", decimal com vírgula, CRLF.

/** Decimal exato a partir de bigint: `units / 10^escala` (ex.: Wh → kWh com escala 3, wei → ETH com escala 18). */
export interface DecimalCsv {
  decimal: bigint;
  escala: number;
}

export type ValorCsv = string | number | bigint | DecimalCsv | null | undefined;

export interface ColunaCsv<Linha> {
  cabecalho: string;
  value: (linha: Linha) => ValorCsv;
}

export const decimalCsv = (decimal: bigint, escala: number): DecimalCsv => ({ decimal, escala });

// Texto que o Excel interpretaria como fórmula ganha um apóstrofo na frente (injeção de CSV).
const INICIO_FORMULA = /^[=+\-@\t\r]/;

function textoDecimal({ decimal, escala }: DecimalCsv): string {
  const negativo = decimal < 0n;
  const digitos = (negativo ? -decimal : decimal).toString().padStart(escala + 1, "0");
  const parteInteira = digitos.slice(0, digitos.length - escala);
  // Mantém só os zeros finais necessários (ETH: 0,012798 em vez de 0,012798000000000000).
  const fracao = escala > 0 ? digitos.slice(-escala).replace(/0+$/, "") : "";
  return `${negativo ? "-" : ""}${parteInteira}${fracao ? `,${fracao}` : ""}`;
}

function celula(valor: ValorCsv): string {
  if (valor === null || valor === undefined) return "";
  let texto: string;
  if (typeof valor === "bigint") texto = valor.toString();
  else if (typeof valor === "number") texto = String(valor).replace(".", ",");
  else if (typeof valor === "object") texto = textoDecimal(valor);
  else texto = INICIO_FORMULA.test(valor) ? `'${valor}` : valor;
  return /[";\r\n]/.test(texto) ? `"${texto.replace(/"/g, '""')}"` : texto;
}

export function paraCsv<Linha>(linhas: readonly Linha[], colunas: readonly ColunaCsv<Linha>[]): string {
  const linhasTexto = [colunas.map((coluna) => celula(coluna.cabecalho)), ...linhas.map((linha) => colunas.map((coluna) => celula(coluna.value(linha))))];
  return `\uFEFF${linhasTexto.map((linha) => linha.join(";")).join("\r\n")}\r\n`;
}

/** Nome com a data local: `lumen-cobrancas-2026-10-22.csv`. */
export function nomeArquivoCsv(base: string, agora = new Date()): string {
  const preencher = (valor: number) => valor.toString().padStart(2, "0");
  return `${base}-${agora.getFullYear()}-${preencher(agora.getMonth() + 1)}-${preencher(agora.getDate())}.csv`;
}

export function baixarCsv(nomeArquivo: string, conteudo: string): void {
  const url = URL.createObjectURL(new Blob([conteudo], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = nomeArquivo;
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
