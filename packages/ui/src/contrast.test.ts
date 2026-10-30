import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Guarda de contraste (WCAG 2.1 AA) dos pares de tokens que a interface realmente usa, nos dois temas.
// Lê os valores do próprio styles.css: mudar um token para um valor fraco quebra este teste.
const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

function declarations(block: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of block.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)) map.set(match[1], match[2].trim());
  return map;
}

const lightBlock = css.slice(css.indexOf(":root {"), css.indexOf("\n}\n", css.indexOf(":root {")));
const darkStart = css.indexOf(':root[data-theme="dark"] {');
const darkBlock = css.slice(darkStart, css.indexOf("\n  }\n", darkStart));
const light = declarations(lightBlock);
const dark = new Map([...light, ...declarations(darkBlock)]);

function resolve(tokens: Map<string, string>, name: string): string {
  let value = tokens.get(name);
  for (let depth = 0; value && depth < 8; depth += 1) {
    const alias = value.match(/^var\((--[\w-]+)\)$/);
    if (!alias) break;
    value = tokens.get(alias[1]);
  }
  if (!value || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`token ${name} não resolve para uma cor hex: ${value}`);
  return value;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((index) => {
    const channel = parseInt(hex.slice(index, index + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(tokens: Map<string, string>, foreground: string, background: string): number {
  const [a, b] = [luminance(resolve(tokens, foreground)), luminance(resolve(tokens, background))];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// [primeiro plano, fundo, mínimo]: 4,5 para texto; 3 para controles, foco e gráficos (1.4.11).
const pairs: Array<[string, string, number]> = [
  ["--ink", "--surface", 4.5],
  ["--ink-soft", "--surface", 4.5],
  ["--muted", "--surface", 4.5],
  ["--muted", "--bg", 4.5],
  ["--muted", "--gray-100", 4.5],
  ["--muted", "--accent-soft", 4.5],
  ["--accent", "--surface", 4.5],
  ["--accent", "--bg", 4.5],
  ["--accent", "--accent-soft", 4.5],
  ["--on-accent", "--accent", 4.5],
  ["--on-accent", "--accent-strong", 4.5],
  ["--ink-soft", "--gray-100", 4.5],
  ["--forest-800", "--emerald-100", 4.5],
  ["--success-fg", "--success-bg", 4.5],
  ["--warning-fg", "--warning-bg", 4.5],
  ["--danger-fg", "--danger-bg", 4.5],
  ["--info-fg", "--info-bg", 4.5],
  ["--danger-fg", "--surface", 4.5],
  ["--disabled-fg", "--disabled-bg", 4.5],
  ["--brand-field-ink", "--brand-field", 4.5],
  ["--brand-field-soft", "--brand-field", 4.5],
  ["--control-border", "--surface", 3],
  ["--control-border", "--bg", 3],
  ["--control-border", "--gray-100", 3],
  ["--danger-border", "--surface", 3],
  ["--chart-bar", "--surface", 3],
  ["--chart-bar-strong", "--surface", 3],
  ["--focus", "--surface", 3],
  ["--focus", "--bg", 3],
  ["--focus", "--accent-soft", 3]
];

describe.each([
  ["claro", light],
  ["escuro", dark]
] as const)("contraste dos tokens (tema %s)", (_theme, tokens) => {
  it.each(pairs)("%s sobre %s ≥ %s:1", (foreground, background, minimum) => {
    expect(ratio(tokens, foreground, background)).toBeGreaterThanOrEqual(minimum);
  });
});
