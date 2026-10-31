// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DataTable } from "./components/DataTable";
import { Dialog } from "./components/Dialog";
import { InfoTip, placeTip } from "./components/InfoTip";
import { Field, KeyValueList, Metric, Section } from "./components/primitives";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// O jsdom não tem PointerEvent: o React deriva enter/leave de pointerover/pointerout e lê pointerType do evento nativo.
function mouse(type: "pointerover" | "pointerout", target: Element) {
  const event = new MouseEvent(type, { bubbles: true, relatedTarget: document.body });
  Object.defineProperty(event, "pointerType", { value: "mouse" });
  act(() => { target.dispatchEvent(event); });
}

const viewport = { width: 375, height: 667 };

describe("placeTip", () => {
  it("fica acima e centralizado quando cabe", () => {
    expect(placeTip({ top: 300, bottom: 324, left: 170, width: 24 }, { width: 200, height: 60 }, viewport))
      .toEqual({ top: 234, left: 82, side: "top" });
  });

  it("vira para baixo sem espaço acima", () => {
    expect(placeTip({ top: 20, bottom: 44, left: 170, width: 24 }, { width: 200, height: 60 }, viewport))
      .toMatchObject({ top: 50, side: "bottom" });
  });

  it("não ultrapassa as bordas da tela", () => {
    expect(placeTip({ top: 300, bottom: 324, left: 0, width: 24 }, { width: 280, height: 60 }, viewport).left).toBe(8);
    expect(placeTip({ top: 300, bottom: 324, left: 360, width: 24 }, { width: 280, height: 60 }, viewport).left).toBe(87);
  });
});

describe("InfoTip", () => {
  it("abre com o mouse depois de um atraso e fecha ao sair", () => {
    vi.useFakeTimers();
    render(<InfoTip label="Contador">Total medido desde a instalação.</InfoTip>);
    const trigger = screen.getByRole("button", { name: "Mais sobre: Contador" });

    mouse("pointerover", trigger);
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => { vi.advanceTimersByTime(300); });
    const tip = screen.getByRole("tooltip");
    expect(tip.textContent).toBe("Total medido desde a instalação.");
    expect(trigger.getAttribute("aria-describedby")).toBe(tip.id);

    mouse("pointerout", trigger);
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(trigger.getAttribute("aria-describedby")).toBeNull();
  });

  it("abre pelo teclado ao focar e fecha com Esc ou ao sair do foco", async () => {
    const user = userEvent.setup();
    render(<><InfoTip label="Tarifa">Preço por Wh.</InfoTip><button type="button">Depois</button></>);
    await user.tab();
    expect(screen.getByRole("tooltip").textContent).toBe("Preço por Wh.");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Mais sobre: Tarifa" }));
    await user.tab({ shift: true });
    await user.tab();
    expect(screen.getByRole("tooltip")).toBeTruthy();
    await user.tab();
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("toque alterna a dica e toque fora fecha", () => {
    render(<><InfoTip label="Bloco">Número do bloco.</InfoTip><p>fora</p></>);
    const trigger = screen.getByRole("button", { name: "Mais sobre: Bloco" });
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("tooltip")).toBeTruthy();
    fireEvent.click(trigger);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.click(trigger);
    fireEvent.pointerDown(screen.getByText("fora"));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("só uma dica fica aberta por vez", () => {
    render(<><InfoTip label="A">Texto A</InfoTip><InfoTip label="B">Texto B</InfoTip></>);
    fireEvent.click(screen.getByRole("button", { name: "Mais sobre: A" }));
    fireEvent.click(screen.getByRole("button", { name: "Mais sobre: B" }));
    expect(screen.getAllByRole("tooltip").map((tip) => tip.textContent)).toEqual(["Texto B"]);
  });

  it("Esc dentro de um diálogo fecha só a dica", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <Dialog onClose={onClose} open title="Cadastro">
        <Field id="device" info="Gravado no firmware." label="ID do dispositivo" required><input /></Field>
      </Dialog>
    );
    await user.click(screen.getByRole("button", { name: "Mais sobre: ID do dispositivo" }));
    expect(screen.getByRole("tooltip")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("encaixa nos primitivos sem mudar o nome acessível do campo e do título", () => {
    render(
      <>
        <Field id="wallet" info="Endereço 0x da carteira." label="Carteira do cliente"><input /></Field>
        <Section info="Explica a seção." title="Conta operacional"><p>corpo</p></Section>
        <Metric info="Explica a métrica." label="Tarifa vigente" value="7" />
        <KeyValueList items={[{ label: "Contador", value: "1 kWh", info: "Nunca diminui." }]} />
        <DataTable caption="T" columns={[{ key: "b", header: "Bloco", info: "Explica a coluna.", render: () => "1" }]} empty="—" rowKey={() => "1"} rows={[1]} />
      </>
    );
    expect(screen.getByLabelText(/Carteira do cliente/).tagName).toBe("INPUT");
    expect(screen.getByRole("heading", { name: "Conta operacional" })).toBeTruthy();
    for (const label of ["Carteira do cliente", "Conta operacional", "Tarifa vigente", "Contador", "Bloco"]) {
      expect(screen.getByRole("button", { name: `Mais sobre: ${label}` })).toBeTruthy();
    }
  });
});
