// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DataTable } from "./components/DataTable";
import { Skeleton } from "./components/Skeleton";
import { plural } from "./format";
import { usePageChrome } from "./route";

afterEach(cleanup);

function Page({ pageKey, title }: { pageKey: string; title: string }) {
  usePageChrome(pageKey, title);
  return <main><h1 tabIndex={-1}>{title}</h1></main>;
}

describe("acabamento da interface", () => {
  it("plural concorda com a quantidade, inclusive bigint", () => {
    expect(plural(1, "medidor", "medidores")).toBe("1 medidor");
    expect(plural(0, "medidor", "medidores")).toBe("0 medidores");
    expect(plural(2n, "cobrança", "cobranças")).toBe("2 cobranças");
  });

  it("Skeleton anuncia o carregamento por texto, não só pela moldura", () => {
    render(<Skeleton label="Carregando medidores…" />);
    expect(screen.getByRole("status").textContent).toContain("Carregando medidores…");
  });

  it("linha clicável da tabela aciona com Enter e Espaço, só quando o foco está na própria linha", async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    render(
      <DataTable
        caption="Itens"
        columns={[{ key: "name", header: "Nome", render: (row: { id: string }) => <button type="button">{row.id}</button> }]}
        onRowClick={onRowClick}
        rowKey={(row) => row.id}
        rows={[{ id: "a" }]}
      />
    );
    const row = screen.getAllByRole("row")[1];
    row.focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(onRowClick).toHaveBeenCalledTimes(2);
    screen.getByRole("button", { name: "a" }).focus();
    await user.keyboard("{Enter}");
    expect(onRowClick).toHaveBeenCalledTimes(2);
  });

  it("troca de tela atualiza o título e leva o foco ao h1; a primeira renderização não rouba o foco", () => {
    const { rerender } = render(<Page pageKey="a" title="Início" />);
    expect(document.title).toBe("Início");
    expect(document.activeElement).toBe(document.body);
    rerender(<Page pageKey="b" title="Consumo" />);
    expect(document.title).toBe("Consumo");
    expect(document.activeElement?.tagName).toBe("H1");
  });
});
