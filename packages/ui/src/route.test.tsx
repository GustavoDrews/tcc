// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { usePathRoute } from "./route";

const paths = { home: "/", bills: "/cobrancas" };

function Probe() {
  const { page, link } = usePathRoute(paths);
  return (
    <>
      <output>{page ?? "404"}</output>
      <a {...link("home")}>Início</a>
      <a {...link("bills")}>Cobranças</a>
    </>
  );
}

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("usePathRoute", () => {
  it("lê o caminho inicial, ignora barra final e marca desconhecido como null", () => {
    window.history.replaceState(null, "", "/cobrancas/");
    render(<Probe />);
    expect(screen.getByRole("status").textContent).toBe("bills");
    cleanup();
    window.history.replaceState(null, "", "/nao-existe");
    render(<Probe />);
    expect(screen.getByRole("status").textContent).toBe("404");
  });

  it("clique atualiza a URL sem recarregar e voltar restaura a tela", async () => {
    const user = userEvent.setup();
    render(<Probe />);
    expect(screen.getByRole("link", { name: "Cobranças" }).getAttribute("href")).toBe("/cobrancas");
    await user.click(screen.getByRole("link", { name: "Cobranças" }));
    expect(window.location.pathname).toBe("/cobrancas");
    expect(screen.getByRole("status").textContent).toBe("bills");
    const length = window.history.length;
    await user.click(screen.getByRole("link", { name: "Cobranças" }));
    expect(window.history.length).toBe(length);

    act(() => {
      window.history.replaceState(null, "", "/");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.getByRole("status").textContent).toBe("home");
  });
});
