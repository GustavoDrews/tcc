import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Guarda de contraste (WCAG 2.1 AA) dos pares de tokens que a interface realmente usa, nos dois temas.
// Lê os valores do próprio estilos.css: mudar um token para um valor fraco quebra este teste.
const css = readFileSync(new URL("./estilos.css", import.meta.url), "utf8");

function declaracoes(bloco: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const correspondencia of bloco.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)) map.set(correspondencia[1], correspondencia[2].trim());
  return map;
}

const blocoClaro = css.slice(css.indexOf(":root {"), css.indexOf("\n}\n", css.indexOf(":root {")));
const inicioEscuro = css.indexOf(':root[data-tema="escuro"] {');
const blocoEscuro = css.slice(inicioEscuro, css.indexOf("\n  }\n", inicioEscuro));
const claro = declaracoes(blocoClaro);
const escuro = new Map([...claro, ...declaracoes(blocoEscuro)]);

function resolve(tokens: Map<string, string>, nome: string): string {
  let valor = tokens.get(nome);
  for (let profundidade = 0; valor && profundidade < 8; profundidade += 1) {
    const alias = valor.match(/^var\((--[\w-]+)\)$/);
    if (!alias) break;
    valor = tokens.get(alias[1]);
  }
  if (!valor || !/^#[0-9a-f]{6}$/i.test(valor)) throw new Error(`token ${nome} não resolve para uma cor hex: ${valor}`);
  return valor;
}

function luminancia(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((indice) => {
    const canal = parseInt(hex.slice(indice, indice + 2), 16) / 255;
    return canal <= 0.03928 ? canal / 12.92 : ((canal + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function razao(tokens: Map<string, string>, foreground: string, fundo: string): number {
  const [a, b] = [luminancia(resolve(tokens, foreground)), luminancia(resolve(tokens, fundo))];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// [primeiro plano, fundo, mínimo]: 4,5 para texto; 3 para controles, foco e gráficos (1.4.11).
const pares: Array<[string, string, number]> = [
  ["--tinta", "--superficie", 4.5],
  ["--tinta-leve", "--superficie", 4.5],
  ["--apagado", "--superficie", 4.5],
  ["--apagado", "--fundo", 4.5],
  ["--apagado", "--cinza-100", 4.5],
  ["--apagado", "--realce-leve", 4.5],
  ["--realce", "--superficie", 4.5],
  ["--realce", "--fundo", 4.5],
  ["--realce", "--realce-leve", 4.5],
  ["--sobre-realce", "--realce", 4.5],
  ["--sobre-realce", "--realce-forte", 4.5],
  ["--tinta-leve", "--cinza-100", 4.5],
  ["--floresta-800", "--esmeralda-100", 4.5],
  ["--sucesso-texto", "--sucesso-fundo", 4.5],
  ["--alerta-texto", "--alerta-fundo", 4.5],
  ["--perigo-texto", "--perigo-fundo", 4.5],
  ["--info-texto", "--info-fundo", 4.5],
  ["--perigo-texto", "--superficie", 4.5],
  ["--desativado-texto", "--desativado-fundo", 4.5],
  ["--marca-campo-tinta", "--marca-campo", 4.5],
  ["--marca-campo-leve", "--marca-campo", 4.5],
  ["--controle-borda", "--superficie", 3],
  ["--controle-borda", "--fundo", 3],
  ["--controle-borda", "--cinza-100", 3],
  ["--perigo-borda", "--superficie", 3],
  ["--grafico-barra", "--superficie", 3],
  ["--grafico-barra-forte", "--superficie", 3],
  ["--foco", "--superficie", 3],
  ["--foco", "--fundo", 3],
  ["--foco", "--realce-leve", 3]
];

describe.each([
  ["claro", claro],
  ["escuro", escuro]
] as const)("contraste dos tokens (tema %s)", (_tema, tokens) => {
  it.each(pares)("%s sobre %s ≥ %s:1", (foreground, fundo, minimo) => {
    expect(razao(tokens, foreground, fundo)).toBeGreaterThanOrEqual(minimo);
  });
});
