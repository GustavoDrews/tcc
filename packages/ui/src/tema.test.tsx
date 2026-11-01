// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AlternarTema } from "./components/AlternarTema";
import { CHAVE_TEMA, lerTemaSalvo } from "./tema";

const root = document.documentElement;
// Raiz do repositório (o ambiente jsdom não expõe import.meta.url como file:).
const repo = resolve(__dirname, "../../..");

beforeEach(() => {
  localStorage.clear();
  delete root.dataset.tema;
});
afterEach(cleanup);

describe("tema claro/escuro", () => {
  it("sem preferência salva começa no claro; storage bloqueado também", () => {
    expect(lerTemaSalvo()).toBe("claro");
    expect(lerTemaSalvo({ getItem: () => { throw new Error("bloqueado"); } })).toBe("claro");
    localStorage.setItem(CHAVE_TEMA, "escuro");
    expect(lerTemaSalvo()).toBe("escuro");
  });

  it("a lâmpada alterna claro ↔ escuro, salva a escolha e diz a ação disponível", async () => {
    const usuario = userEvent.setup();
    render(<AlternarTema />);
    const button = screen.getByRole("button", { name: "Ativar tema escuro" });
    expect(button.getAttribute("title")).toBe("Ativar tema escuro");

    await usuario.click(button);
    expect(root.dataset.tema).toBe("escuro");
    expect(localStorage.getItem(CHAVE_TEMA)).toBe("escuro");
    expect(screen.getByRole("button", { name: "Ativar tema claro" })).toBeTruthy();

    await usuario.click(screen.getByRole("button", { name: "Ativar tema claro" }));
    expect(root.dataset.tema).toBe("claro");
    expect(localStorage.getItem(CHAVE_TEMA)).toBe("claro");
  });

  it("funciona pelo teclado (Tab + Enter/Espaço)", async () => {
    const usuario = userEvent.setup();
    render(<AlternarTema />);
    await usuario.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Ativar tema escuro" }));
    await usuario.keyboard("{Enter}");
    expect(root.dataset.tema).toBe("escuro");
    await usuario.keyboard(" ");
    expect(root.dataset.tema).toBe("claro");
  });

  it("após recarregar, o botão reflete a preferência salva", () => {
    localStorage.setItem(CHAVE_TEMA, "escuro");
    render(<AlternarTema />);
    expect(screen.getByRole("button", { name: "Ativar tema claro" })).toBeTruthy();
  });

  it.each(["client", "distributor"])("index.html do app %s aplica o tema salvo antes da primeira pintura", (app) => {
    const html = readFileSync(resolve(repo, `apps/${app}/index.html`), "utf8");
    const inline = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(inline).toContain(`"${CHAVE_TEMA}"`);
    const executar = (salvo: string | null) => {
      delete root.dataset.tema;
      localStorage.clear();
      if (salvo) localStorage.setItem(CHAVE_TEMA, salvo);
      new Function(inline!)();
      return root.dataset.tema;
    };
    expect(executar(null)).toBe("claro");
    expect(executar("escuro")).toBe("escuro");
    expect(executar("claro")).toBe("claro");
  });

  it("tokens do tema escuro valem só na tela: a impressão (segunda via) usa sempre o tema claro", () => {
    const css = readFileSync(resolve(repo, "packages/ui/src/estilos.css"), "utf8");
    const regrasEscuro = [...css.matchAll(/\[data-tema="escuro"\]/g)].map((correspondencia) => correspondencia.index!);
    expect(regrasEscuro.length).toBeGreaterThan(0);
    const blocoTela = css.indexOf("@media screen {");
    const fimTela = css.indexOf("\n}\n", blocoTela);
    for (const indice of regrasEscuro) expect(indice > blocoTela && indice < fimTela).toBe(true);
  });
});
