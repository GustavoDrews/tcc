// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabelaDados } from "./components/TabelaDados";
import { Esqueleto } from "./components/Esqueleto";
import { plural } from "./formato";
import { useMolduraPagina } from "./rota";

afterEach(cleanup);

function Pagina({ chavePagina, title }: { chavePagina: string; title: string }) {
  useMolduraPagina(chavePagina, title);
  return <main><h1 tabIndex={-1}>{title}</h1></main>;
}

describe("acabamento da interface", () => {
  it("plural concorda com a quantidade, inclusive bigint", () => {
    expect(plural(1, "medidor", "medidores")).toBe("1 medidor");
    expect(plural(0, "medidor", "medidores")).toBe("0 medidores");
    expect(plural(2n, "cobrança", "cobranças")).toBe("2 cobranças");
  });

  it("Skeleton anuncia o carregamento por texto, não só pela moldura", () => {
    render(<Esqueleto rotulo="Carregando medidores…" />);
    expect(screen.getByRole("status").textContent).toContain("Carregando medidores…");
  });

  it("linha clicável da tabela aciona com Enter e Espaço, só quando o foco está na própria linha", async () => {
    const usuario = userEvent.setup();
    const onCliqueLinha = vi.fn();
    render(
      <TabelaDados
        legenda="Itens"
        vazio="Vazio"
        colunas={[{ chave: "nome", cabecalho: "Nome", renderizar: (linha: { id: string }) => <button type="button">{linha.id}</button> }]}
        onCliqueLinha={onCliqueLinha}
        chaveLinha={(linha) => linha.id}
        linhas={[{ id: "a" }]}
      />
    );
    const linha = screen.getAllByRole("row")[1];
    linha.focus();
    await usuario.keyboard("{Enter}");
    await usuario.keyboard(" ");
    expect(onCliqueLinha).toHaveBeenCalledTimes(2);
    screen.getByRole("button", { name: "a" }).focus();
    await usuario.keyboard("{Enter}");
    expect(onCliqueLinha).toHaveBeenCalledTimes(2);
  });

  it("troca de tela atualiza o título e leva o foco ao h1; a primeira renderização não rouba o foco", () => {
    const { rerender } = render(<Pagina chavePagina="a" title="Início" />);
    expect(document.title).toBe("Início");
    expect(document.activeElement).toBe(document.body);
    rerender(<Pagina chavePagina="b" title="Consumo" />);
    expect(document.title).toBe("Consumo");
    expect(document.activeElement?.tagName).toBe("H1");
  });
});
