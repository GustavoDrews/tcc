// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { useRotaCaminho } from "./rota";

const caminhos = { inicio: "/", cobrancas: "/cobrancas" };

function Sonda() {
  const { pagina, link } = useRotaCaminho(caminhos);
  return (
    <>
      <output>{pagina ?? "404"}</output>
      <a {...link("inicio")}>Início</a>
      <a {...link("cobrancas")}>Cobranças</a>
    </>
  );
}

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("useRotaCaminho", () => {
  it("lê o caminho inicial, ignora barra final e marca desconhecido como null", () => {
    window.history.replaceState(null, "", "/cobrancas/");
    render(<Sonda />);
    expect(screen.getByRole("status").textContent).toBe("cobrancas");
    cleanup();
    window.history.replaceState(null, "", "/nao-existe");
    render(<Sonda />);
    expect(screen.getByRole("status").textContent).toBe("404");
  });

  it("clique atualiza a URL sem recarregar e voltar restaura a tela", async () => {
    const usuario = userEvent.setup();
    render(<Sonda />);
    expect(screen.getByRole("link", { name: "Cobranças" }).getAttribute("href")).toBe("/cobrancas");
    await usuario.click(screen.getByRole("link", { name: "Cobranças" }));
    expect(window.location.pathname).toBe("/cobrancas");
    expect(screen.getByRole("status").textContent).toBe("cobrancas");
    const length = window.history.length;
    await usuario.click(screen.getByRole("link", { name: "Cobranças" }));
    expect(window.history.length).toBe(length);

    act(() => {
      window.history.replaceState(null, "", "/");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.getByRole("status").textContent).toBe("inicio");
  });
});
