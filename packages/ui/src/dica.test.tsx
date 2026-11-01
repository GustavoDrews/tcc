// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabelaDados } from "./components/TabelaDados";
import { Dialogo } from "./components/Dialogo";
import { Dica, posicionarDica } from "./components/Dica";
import { Campo, ListaChaveValor, Metrica, Secao } from "./components/primitivos";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// O jsdom não tem PointerEvent: o React deriva entrarNo/leave de pointerover/pointerout e lê pointerType do evento nativo.
function mouse(tipo: "pointerover" | "pointerout", alvo: Element) {
  const evento = new MouseEvent(tipo, { bubbles: true, relatedTarget: document.body });
  Object.defineProperty(evento, "pointerType", { value: "mouse" });
  act(() => { alvo.dispatchEvent(evento); });
}

const viewport = { width: 375, height: 667 };

describe("posicionarDica", () => {
  it("fica acima e centralizado quando cabe", () => {
    expect(posicionarDica({ top: 300, bottom: 324, left: 170, width: 24 }, { width: 200, height: 60 }, viewport))
      .toEqual({ top: 234, left: 82, lado: "acima" });
  });

  it("vira para baixo sem espaço acima", () => {
    expect(posicionarDica({ top: 20, bottom: 44, left: 170, width: 24 }, { width: 200, height: 60 }, viewport))
      .toMatchObject({ top: 50, lado: "abaixo" });
  });

  it("não ultrapassa as bordas da tela", () => {
    expect(posicionarDica({ top: 300, bottom: 324, left: 0, width: 24 }, { width: 280, height: 60 }, viewport).left).toBe(8);
    expect(posicionarDica({ top: 300, bottom: 324, left: 360, width: 24 }, { width: 280, height: 60 }, viewport).left).toBe(87);
  });
});

describe("Dica", () => {
  it("abre com o mouse depois de um atraso e fecha ao sair", () => {
    vi.useFakeTimers();
    render(<Dica rotulo="Contador">Total medido desde a instalação.</Dica>);
    const gatilho = screen.getByRole("button", { name: "Mais sobre: Contador" });

    mouse("pointerover", gatilho);
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => { vi.advanceTimersByTime(300); });
    const balao = screen.getByRole("tooltip");
    expect(balao.textContent).toBe("Total medido desde a instalação.");
    expect(gatilho.getAttribute("aria-describedby")).toBe(balao.id);

    mouse("pointerout", gatilho);
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(gatilho.getAttribute("aria-describedby")).toBeNull();
  });

  it("abre pelo teclado ao focar e fecha com Esc ou ao sair do foco", async () => {
    const usuario = userEvent.setup();
    render(<><Dica rotulo="Tarifa">Preço por Wh.</Dica><button type="button">Depois</button></>);
    await usuario.tab();
    expect(screen.getByRole("tooltip").textContent).toBe("Preço por Wh.");
    await usuario.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Mais sobre: Tarifa" }));
    await usuario.tab({ shift: true });
    await usuario.tab();
    expect(screen.getByRole("tooltip")).toBeTruthy();
    await usuario.tab();
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("toque alterna a dica e toque fora fecha", () => {
    render(<><Dica rotulo="Bloco">Número do bloco.</Dica><p>fora</p></>);
    const gatilho = screen.getByRole("button", { name: "Mais sobre: Bloco" });
    fireEvent.click(gatilho);
    expect(gatilho.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("tooltip")).toBeTruthy();
    fireEvent.click(gatilho);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.click(gatilho);
    fireEvent.pointerDown(screen.getByText("fora"));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("só uma dica fica aberta por vez", () => {
    render(<><Dica rotulo="A">Texto A</Dica><Dica rotulo="B">Texto B</Dica></>);
    fireEvent.click(screen.getByRole("button", { name: "Mais sobre: A" }));
    fireEvent.click(screen.getByRole("button", { name: "Mais sobre: B" }));
    expect(screen.getAllByRole("tooltip").map((balao) => balao.textContent)).toEqual(["Texto B"]);
  });

  it("Esc dentro de um diálogo fecha só a dica", async () => {
    const usuario = userEvent.setup();
    const onFechar = vi.fn();
    render(
      <Dialogo onFechar={onFechar} open title="Cadastro">
        <Campo id="device" info="Gravado no firmware." rotulo="ID do dispositivo" required><input /></Campo>
      </Dialogo>
    );
    await usuario.click(screen.getByRole("button", { name: "Mais sobre: ID do dispositivo" }));
    expect(screen.getByRole("tooltip")).toBeTruthy();
    await usuario.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(onFechar).not.toHaveBeenCalled();
    await usuario.keyboard("{Escape}");
    expect(onFechar).toHaveBeenCalledTimes(1);
  });

  it("encaixa nos primitivos sem mudar o nome acessível do campo e do título", () => {
    render(
      <>
        <Campo id="carteira" info="Endereço 0x da carteira." rotulo="Carteira do cliente"><input /></Campo>
        <Secao info="Explica a seção." title="Conta operacional"><p>corpo</p></Secao>
        <Metrica info="Explica a métrica." rotulo="Tarifa vigente" value="7" />
        <ListaChaveValor itens={[{ rotulo: "Contador", value: "1 kWh", info: "Nunca diminui." }]} />
        <TabelaDados legenda="T" colunas={[{ chave: "b", cabecalho: "Bloco", info: "Explica a coluna.", renderizar: () => "1" }]} vazio="—" chaveLinha={() => "1"} linhas={[1]} />
      </>
    );
    expect(screen.getByLabelText(/Carteira do cliente/).tagName).toBe("INPUT");
    expect(screen.getByRole("heading", { name: "Conta operacional" })).toBeTruthy();
    for (const rotulo of ["Carteira do cliente", "Conta operacional", "Tarifa vigente", "Contador", "Bloco"]) {
      expect(screen.getByRole("button", { name: `Mais sobre: ${rotulo}` })).toBeTruthy();
    }
  });
});
