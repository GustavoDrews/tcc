// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThemeToggle } from "./components/ThemeToggle";
import { THEME_STORAGE_KEY, readStoredTheme } from "./theme";

const root = document.documentElement;
// Raiz do repositório (o ambiente jsdom não expõe import.meta.url como file:).
const repo = resolve(__dirname, "../../..");

beforeEach(() => {
  localStorage.clear();
  delete root.dataset.theme;
});
afterEach(cleanup);

describe("tema claro/escuro", () => {
  it("sem preferência salva começa no claro; storage bloqueado também", () => {
    expect(readStoredTheme()).toBe("light");
    expect(readStoredTheme({ getItem: () => { throw new Error("bloqueado"); } })).toBe("light");
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    expect(readStoredTheme()).toBe("dark");
  });

  it("a lâmpada alterna claro ↔ escuro, salva a escolha e diz a ação disponível", async () => {
    const user = userEvent.setup();
    render(<ThemeToggle />);
    const button = screen.getByRole("button", { name: "Ativar tema escuro" });
    expect(button.getAttribute("title")).toBe("Ativar tema escuro");

    await user.click(button);
    expect(root.dataset.theme).toBe("dark");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(screen.getByRole("button", { name: "Ativar tema claro" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Ativar tema claro" }));
    expect(root.dataset.theme).toBe("light");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });

  it("funciona pelo teclado (Tab + Enter/Espaço)", async () => {
    const user = userEvent.setup();
    render(<ThemeToggle />);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Ativar tema escuro" }));
    await user.keyboard("{Enter}");
    expect(root.dataset.theme).toBe("dark");
    await user.keyboard(" ");
    expect(root.dataset.theme).toBe("light");
  });

  it("após recarregar, o botão reflete a preferência salva", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    render(<ThemeToggle />);
    expect(screen.getByRole("button", { name: "Ativar tema claro" })).toBeTruthy();
  });

  it.each(["client", "distributor"])("index.html do %s aplica o tema salvo antes da primeira pintura", (app) => {
    const html = readFileSync(resolve(repo, `apps/${app}/index.html`), "utf8");
    const inline = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(inline).toContain(`"${THEME_STORAGE_KEY}"`);
    const run = (stored: string | null) => {
      delete root.dataset.theme;
      localStorage.clear();
      if (stored) localStorage.setItem(THEME_STORAGE_KEY, stored);
      new Function(inline!)();
      return root.dataset.theme;
    };
    expect(run(null)).toBe("light");
    expect(run("dark")).toBe("dark");
    expect(run("light")).toBe("light");
  });

  it("tokens do tema escuro valem só na tela: a impressão (segunda via) usa sempre o tema claro", () => {
    const css = readFileSync(resolve(repo, "packages/ui/src/styles.css"), "utf8");
    const darkRules = [...css.matchAll(/\[data-theme="dark"\]/g)].map((match) => match.index!);
    expect(darkRules.length).toBeGreaterThan(0);
    const screenBlock = css.indexOf("@media screen {");
    const screenEnd = css.indexOf("\n}\n", screenBlock);
    for (const index of darkRules) expect(index > screenBlock && index < screenEnd).toBe(true);
  });
});
