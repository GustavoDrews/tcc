// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BarChart, StepLineChart } from "./charts/charts";
import { Button } from "./components/Button";
import { DataTable, compareSortValues, type Column } from "./components/DataTable";
import { Dialog } from "./components/Dialog";
import { LumenMark } from "./components/Logo";
import { Badge, EmptyState, Field, Notice } from "./components/primitives";
import { TxStatus, isTransactionInFlight } from "./components/TxStatus";

afterEach(cleanup);

const HASH = `0x${"ab".repeat(32)}` as const;

interface Row { id: string; name: string; amount: bigint; eligible: boolean }

const rows: Row[] = Array.from({ length: 12 }, (_, index) => ({
  id: String(index + 1),
  name: `Medidor ${index + 1}`,
  amount: BigInt((index * 7) % 5) * 10n ** 20n,
  eligible: index % 3 !== 0
}));

const columns: Array<Column<Row>> = [
  { key: "name", header: "Nome", render: (row) => row.name, sortValue: (row) => row.name },
  { key: "amount", header: "Valor", render: (row) => row.amount.toString(), sortValue: (row) => row.amount }
];

function SelectableTable({ onChange }: { onChange?: (keys: Set<string>) => void }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  return (
    <>
      <output data-testid="count">{selected.size}</output>
      <DataTable
        caption="Teste"
        columns={columns}
        empty="Vazio"
        filter={{ label: "Elegibilidade", options: [{ value: "yes", label: "Elegíveis" }], predicate: (row) => row.eligible }}
        pageSize={5}
        rowKey={(row) => row.id}
        rows={rows}
        search={{ placeholder: "Buscar", text: (row) => row.name }}
        selection={{
          selected,
          onChange: (next) => {
            setSelected(next);
            onChange?.(next);
          },
          isSelectable: (row) => row.eligible,
          rowLabel: (row) => row.name
        }}
      />
    </>
  );
}

describe("DataTable", () => {
  it("pagina, busca e mostra mensagem quando a busca não encontra nada", async () => {
    const user = userEvent.setup();
    render(<SelectableTable />);
    expect(screen.getAllByRole("row")).toHaveLength(6);
    expect(screen.getByText("1–5 de 12")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(screen.getByText("Medidor 6")).toBeTruthy();

    await user.type(screen.getByPlaceholderText("Buscar"), "Medidor 1");
    // Medidor 1, 10, 11, 12 — volta para a primeira página ao buscar.
    expect(screen.getAllByRole("row")).toHaveLength(5);
    expect(screen.queryByRole("navigation")).toBeNull();
    await user.clear(screen.getByPlaceholderText("Buscar"));
    await user.type(screen.getByPlaceholderText("Buscar"), "inexistente");
    expect(screen.getByText("Nenhum resultado para a busca ou filtro atual.")).toBeTruthy();
  });

  it("ordena bigint sem converter para number", async () => {
    const user = userEvent.setup();
    render(<SelectableTable />);
    await user.click(screen.getByRole("button", { name: /Valor/ }));
    const header = screen.getByRole("columnheader", { name: /Valor/ });
    expect(header.getAttribute("aria-sort")).toBe("ascending");
    const firstValue = within(screen.getAllByRole("row")[1]).getAllByRole("cell")[2].textContent;
    expect(firstValue).toBe("0");
    await user.click(screen.getByRole("button", { name: /Valor/ }));
    expect(header.getAttribute("aria-sort")).toBe("descending");
    expect(within(screen.getAllByRole("row")[1]).getAllByRole("cell")[2].textContent).toBe((4n * 10n ** 20n).toString());
  });

  it("seleciona linhas, impede selecionar inelegíveis e 'todos' cobre só elegíveis filtrados", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<SelectableTable onChange={onChange} />);
    const ineligible = screen.getByRole("checkbox", { name: "Selecionar Medidor 1" });
    expect((ineligible as HTMLInputElement).disabled).toBe(true);

    await user.click(screen.getByRole("checkbox", { name: "Selecionar Medidor 2" }));
    expect(screen.getByTestId("count").textContent).toBe("1");
    await user.click(screen.getByRole("checkbox", { name: "Selecionar Medidor 2" }));
    expect(screen.getByTestId("count").textContent).toBe("0");

    await user.click(screen.getByRole("checkbox", { name: "Selecionar todos os itens elegíveis filtrados" }));
    // 12 linhas, índices 0,3,6,9 inelegíveis → 8 elegíveis, inclusive fora da página atual.
    expect(screen.getByTestId("count").textContent).toBe("8");
    expect([...onChange.mock.lastCall![0]].sort()).toEqual(["11", "12", "2", "3", "5", "6", "8", "9"]);

    await user.type(screen.getByPlaceholderText("Buscar"), "Medidor 1");
    await user.click(screen.getByRole("checkbox", { name: "Selecionar todos os itens elegíveis filtrados" }));
    // Desmarca apenas os filtrados elegíveis (11 e 12); os demais continuam.
    expect(screen.getByTestId("count").textContent).toBe("6");
  });

  it("combina filtros, mostra a contagem, limpa e volta à primeira página", async () => {
    const user = userEvent.setup();
    const rows: Row[] = Array.from({ length: 12 }, (_, index) => ({ id: String(index + 1), name: `Medidor ${index + 1}`, amount: BigInt(index), eligible: index % 3 !== 0 }));
    render(
      <DataTable
        caption="Medidores"
        columns={columns}
        empty={<EmptyState title="Nada" />}
        filters={[
          { label: "Elegível", options: [{ value: "yes", label: "Sim" }], predicate: (row, value) => row.eligible === (value === "yes") },
          { label: "Par", options: [{ value: "even", label: "Par" }], predicate: (row) => Number(row.id) % 2 === 0 }
        ]}
        pageSize={5}
        rowKey={(row) => row.id}
        rows={rows}
      />
    );
    await user.click(screen.getByRole("button", { name: "Próxima página" }));
    await user.selectOptions(screen.getByLabelText("Elegível"), "yes");
    await user.selectOptions(screen.getByLabelText("Par"), "even");
    // Elegíveis (índice % 3 ≠ 0) e id par: 2, 6, 8, 12.
    expect(screen.getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0].textContent)).toEqual(["Medidor 2", "Medidor 6", "Medidor 8", "Medidor 12"]);
    expect(screen.getByText("4 de 12")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Limpar filtros" }));
    expect(screen.getByText("1–5 de 12")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Limpar filtros" })).toBeNull();
  });

  it("exporta todas as linhas filtradas e ordenadas, não só a página atual", async () => {
    const user = userEvent.setup();
    const blobs: Blob[] = [];
    Object.assign(URL, { createObjectURL: (blob: Blob) => { blobs.push(blob); return "blob:csv"; }, revokeObjectURL: () => undefined });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const rows: Row[] = Array.from({ length: 12 }, (_, index) => ({ id: String(index + 1), name: `Medidor ${index + 1}`, amount: BigInt(index), eligible: true }));
    render(
      <DataTable
        caption="Medidores"
        columns={columns}
        empty={<EmptyState title="Nada" />}
        exportCsv={{ fileName: "teste", columns: [{ header: "ID", value: (row) => row.id }, { header: "Valor", value: (row) => row.amount }] }}
        initialSort={{ key: "amount", direction: "desc" }}
        pageSize={5}
        rowKey={(row) => row.id}
        rows={rows}
        search={{ placeholder: "Buscar", text: (row) => row.name }}
      />
    );
    await user.type(screen.getByPlaceholderText("Buscar"), "Medidor 1");
    await user.click(screen.getByRole("button", { name: "Exportar para Excel" }));
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.readAsText(blobs[0]);
    });
    expect(text.trim().split("\r\n")).toEqual(["ID;Valor", "12;11", "11;10", "10;9", "1;0"]);
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toMatch(/^teste-\d{4}-\d{2}-\d{2}\.csv$/);
    click.mockRestore();
  });

  it("no celular: seletor 'Ordenar por' ordena e cada célula leva o rótulo da coluna para o cartão", async () => {
    const user = userEvent.setup();
    render(<SelectableTable />);
    await user.selectOptions(screen.getByLabelText("Ordenar por"), "amount:desc");
    expect(screen.getByRole("columnheader", { name: /Valor/ }).getAttribute("aria-sort")).toBe("descending");
    const firstRow = screen.getAllByRole("row")[1];
    expect(within(firstRow).getAllByRole("cell")[2].textContent).toBe((4n * 10n ** 20n).toString());
    expect(within(firstRow).getAllByRole("cell").map((cell) => cell.getAttribute("data-label"))).toEqual(["Selecionar", "Nome", "Valor"]);
    expect(screen.getByRole("table").classList.contains("ui-table-responsive")).toBe(true);
  });

  it("mostra o estado vazio quando não há linhas", () => {
    render(<DataTable caption="Vazio" columns={columns} empty={<EmptyState title="Nada aqui" />} rowKey={(row) => row.id} rows={[]} />);
    expect(screen.getByText("Nada aqui")).toBeTruthy();
  });

  it("texto curto (data, intervalo) não quebra; frase longa e conteúdo composto quebram normalmente", () => {
    const cells: Array<Column<{ id: string }>> = [
      { key: "short", header: "Curto", render: () => "26/10/2026, 12:04" },
      { key: "long", header: "Longo", render: () => "Correção de segurança na conexão com o Oracle" },
      { key: "node", header: "Composto", render: () => <span>Aguardando</span> }
    ];
    render(<DataTable caption="Quebra" columns={cells} empty="—" rowKey={(row) => row.id} rows={[{ id: "1" }]} />);
    expect(screen.getByText("26/10/2026, 12:04").className).toContain("ui-nowrap");
    expect(screen.getByText(/Correção de segurança/).className).not.toContain("ui-nowrap");
    expect(screen.getByText("Aguardando").closest("td")!.className).not.toContain("ui-nowrap");
  });

  it("compareSortValues ordena nulos por último", () => {
    expect([3n, null, 1n].sort(compareSortValues)).toEqual([1n, 3n, null]);
  });
});

describe("Dialog", () => {
  it("abre com foco interno, fecha com Esc e respeita dismissible=false", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { rerender } = render(
      <Dialog onClose={onClose} open title="Confirmar"><button>Interno</button></Dialog>
    );
    expect(screen.getByRole("dialog", { name: "Confirmar" })).toBeTruthy();
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(<Dialog dismissible={false} onClose={onClose} open title="Confirmar"><button>Interno</button></Dialog>);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("button", { name: "Fechar" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("não renderiza fechado", () => {
    render(<Dialog onClose={() => undefined} open={false} title="X">conteúdo</Dialog>);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Field", () => {
  it("liga label, obrigatório e erro ao controle", () => {
    render(
      <Field error="Campo obrigatório." id="device" label="Device ID" required>
        <input />
      </Field>
    );
    const input = screen.getByLabelText(/Device ID/);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect((input as HTMLInputElement).required).toBe(true);
    expect(input.getAttribute("aria-describedby")).toBe("device-error");
    expect(screen.getByText("Campo obrigatório.")).toBeTruthy();
  });

  it("marca campos opcionais", () => {
    render(<Field id="c" label="Cliente"><input /></Field>);
    expect(screen.getByText("opcional").className).toBe("ui-optional");
  });
});

describe("Button", () => {
  it("fica desabilitado durante loading", () => {
    const onClick = vi.fn();
    render(<Button loading onClick={onClick}>Enviar</Button>);
    const button = screen.getByRole("button", { name: "Enviar" });
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
    expect(button.getAttribute("aria-busy")).toBe("true");
  });
});

describe("TxStatus", () => {
  it("diferencia preparada, enviada, confirmada, revertida e erro", () => {
    const { rerender, container } = render(<TxStatus state={{ phase: "idle" }} />);
    expect(container.textContent).toBe("");

    rerender(<TxStatus state={{ phase: "preparing" }} />);
    expect(screen.getByRole("status").textContent).toContain("Validando operação");
    rerender(<TxStatus state={{ phase: "submitted", hash: HASH }} />);
    expect(screen.getByRole("status").textContent).toContain(HASH);
    expect(screen.getByRole("status").textContent).not.toContain("confirmada");
    rerender(<TxStatus state={{ phase: "confirmed", hash: HASH }} />);
    expect(screen.getByRole("status").getAttribute("data-phase")).toBe("confirmed");
    rerender(<TxStatus state={{ phase: "reverted", hash: HASH, message: "BillAlreadyExists" }} />);
    expect(screen.getByRole("alert").textContent).toContain("Operação recusada");
    rerender(<TxStatus state={{ phase: "error", message: "Carteira recusou." }} />);
    expect(screen.getByRole("alert").textContent).toContain("Carteira recusou.");
    expect(screen.getByRole("alert").textContent).not.toContain("recusada");
  });

  it("isTransactionInFlight só é verdadeiro antes do receipt", () => {
    expect(isTransactionInFlight({ phase: "awaiting-wallet" })).toBe(true);
    expect(isTransactionInFlight({ phase: "confirming", hash: HASH })).toBe(true);
    expect(isTransactionInFlight({ phase: "confirmed", hash: HASH })).toBe(false);
    expect(isTransactionInFlight({ phase: "error", message: "x" })).toBe(false);
  });
});

describe("Badge e Notice", () => {
  it("aplicam o tom semântico", () => {
    render(<><Badge tone="warning">Pendente</Badge><Notice tone="danger" title="Falha" /></>);
    expect(screen.getByText("Pendente").className).toContain("ui-tone-warning");
    expect(screen.getByRole("alert").textContent).toContain("Falha");
  });
});

describe("gráficos", () => {
  it("BarChart rotula valores e mostra lacuna para mês sem leitura", () => {
    render(
      <BarChart
        data={[
          { key: "a", label: "jan", value: 1.5, display: "1,500 kWh" },
          { key: "b", label: "fev", value: null, display: "" },
          { key: "c", label: "mar", value: 3, display: "3,000 kWh" }
        ]}
        highlightKey="c"
        title="Consumo mensal"
        unit="kWh"
      />
    );
    const svg = screen.getByRole("img");
    expect(svg.getAttribute("aria-label")).toContain("fev: sem leitura");
    expect(svg.querySelectorAll("rect")).toHaveLength(2);
    expect(svg.querySelector(".ui-bar-highlight title")?.textContent).toBe("mar: 3,000 kWh");
    // Sem alternância para tabela: o resumo acessível fica no próprio gráfico.
    expect(screen.queryByText("Ver dados em tabela")).toBeNull();
    expect(document.querySelector("details")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("StepLineChart desenha um ponto por leitura", () => {
    render(
      <StepLineChart
        domain={{ start: 0, end: 10, startLabel: "01/03", endLabel: "31/03" }}
        points={[
          { key: "1", x: 2, y: 0.1, xLabel: "02/03", display: "0,100 kWh" },
          { key: "2", x: 5, y: 0.4, xLabel: "05/03", display: "0,400 kWh" }
        ]}
        title="Acumulado"
        unit="kWh"
      />
    );
    expect(screen.getByRole("img").querySelectorAll("circle")).toHaveLength(2);
    expect(screen.getByRole("img").querySelector("path")?.getAttribute("d")).toMatch(/^M .* H .* V /);
  });

  it("StepLineChart descreve todos os pontos da série em texto, sem tabela nem controle visual", () => {
    const points = [1, 2, 3, 4, 5].map((day) => ({ key: `${day}`, x: day, y: day / 10, xLabel: `0${day}/03`, display: `0,${day}00 kWh` }));
    render(<StepLineChart domain={{ start: 0, end: 10, startLabel: "01/03", endLabel: "31/03" }} points={points} title="Acumulado" unit="kWh" />);
    const svg = screen.getByRole("img");
    const description = document.getElementById(svg.getAttribute("aria-describedby")!)!;
    expect(within(description).getAllByRole("listitem").map((item) => item.textContent)).toEqual(
      points.map((point) => `${point.xLabel}: ${point.display}`)
    );
    expect(description.className).toContain("ui-visually-hidden");
    expect(document.querySelector("details")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("LumenMark", () => {
  it("usa as cores de cada variante da marca", () => {
    const { container } = render(<><LumenMark variant="client" /><LumenMark size={16} variant="distributor" /></>);
    const [client, distributor] = Array.from(container.querySelectorAll("svg"));
    expect(client.querySelector("rect")?.getAttribute("fill")).toBe("#0f3a2b");
    expect(client.querySelector("path")?.getAttribute("fill")).toBe("#9fd3b4");
    expect(distributor.querySelector("rect")?.getAttribute("fill")).toBe("#1d7a52");
    expect(distributor.getAttribute("width")).toBe("16");
    expect(client.getAttribute("aria-hidden")).toBe("true");
  });
});
