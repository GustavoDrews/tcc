// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GraficoBarras, GraficoDegraus } from "./charts/graficos";
import { Botao } from "./components/Botao";
import { TabelaDados, compararValoresOrdenacao, type Coluna } from "./components/TabelaDados";
import { Dialogo } from "./components/Dialogo";
import { MarcaLumen } from "./components/Logo";
import { Selo, EstadoVazio, Campo, Aviso } from "./components/primitivos";
import { EstadoTransacao, isTransacaoEmAndamento } from "./components/EstadoTransacao";

afterEach(cleanup);

const HASH = `0x${"ab".repeat(32)}` as const;

interface Linha { id: string; nome: string; valor: bigint; elegivel: boolean }

const linhas: Linha[] = Array.from({ length: 12 }, (_, indice) => ({
  id: String(indice + 1),
  nome: `Medidor ${indice + 1}`,
  valor: BigInt((indice * 7) % 5) * 10n ** 20n,
  elegivel: indice % 3 !== 0
}));

const colunas: Array<Coluna<Linha>> = [
  { chave: "nome", cabecalho: "Nome", renderizar: (linha) => linha.nome, valorOrdenacao: (linha) => linha.nome },
  { chave: "valor", cabecalho: "Valor", renderizar: (linha) => linha.valor.toString(), valorOrdenacao: (linha) => linha.valor }
];

function TabelaSelecionavel({ onChange }: { onChange?: (chaves: Set<string>) => void }) {
  const [selecionado, setSelecionados] = useState<Set<string>>(new Set());
  return (
    <>
      <output data-testid="count">{selecionado.size}</output>
      <TabelaDados
        legenda="Teste"
        colunas={colunas}
        vazio="Vazio"
        tamanhoPagina={5}
        chaveLinha={(linha) => linha.id}
        linhas={linhas}
        busca={{ placeholder: "Buscar", texto: (linha) => linha.nome }}
        selecao={{
          selected: selecionado,
          onChange: (proximo) => {
            setSelecionados(proximo);
            onChange?.(proximo);
          },
          isSelecionavel: (linha) => linha.elegivel,
          rotuloLinha: (linha) => linha.nome
        }}
      />
    </>
  );
}

describe("TabelaDados", () => {
  it("pagina, busca e mostra mensagem quando a busca não encontra nada", async () => {
    const usuario = userEvent.setup();
    render(<TabelaSelecionavel />);
    expect(screen.getAllByRole("row")).toHaveLength(6);
    expect(screen.getByText("1–5 de 12")).toBeTruthy();
    await usuario.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(screen.getByText("Medidor 6")).toBeTruthy();

    await usuario.type(screen.getByPlaceholderText("Buscar"), "Medidor 1");
    // Medidor 1, 10, 11, 12: volta para a primeira página ao buscar.
    expect(screen.getAllByRole("row")).toHaveLength(5);
    expect(screen.queryByRole("navigation")).toBeNull();
    await usuario.clear(screen.getByPlaceholderText("Buscar"));
    await usuario.type(screen.getByPlaceholderText("Buscar"), "inexistente");
    expect(screen.getByText("Nenhum resultado para a busca ou filtro atual.")).toBeTruthy();
  });

  it("ordena bigint sem converter para number", async () => {
    const usuario = userEvent.setup();
    render(<TabelaSelecionavel />);
    await usuario.click(screen.getByRole("button", { name: /Valor/ }));
    const cabecalho = screen.getByRole("columnheader", { name: /Valor/ });
    expect(cabecalho.getAttribute("aria-sort")).toBe("ascending");
    const primeiroValor = within(screen.getAllByRole("row")[1]).getAllByRole("cell")[2].textContent;
    expect(primeiroValor).toBe("0");
    await usuario.click(screen.getByRole("button", { name: /Valor/ }));
    expect(cabecalho.getAttribute("aria-sort")).toBe("descending");
    expect(within(screen.getAllByRole("row")[1]).getAllByRole("cell")[2].textContent).toBe((4n * 10n ** 20n).toString());
  });

  it("seleciona linhas, impede selecionar inelegíveis e 'todos' cobre só elegíveis filtrados", async () => {
    const usuario = userEvent.setup();
    const onChange = vi.fn();
    render(<TabelaSelecionavel onChange={onChange} />);
    const inelegivel = screen.getByRole("checkbox", { name: "Selecionar Medidor 1" });
    expect((inelegivel as HTMLInputElement).disabled).toBe(true);

    await usuario.click(screen.getByRole("checkbox", { name: "Selecionar Medidor 2" }));
    expect(screen.getByTestId("count").textContent).toBe("1");
    await usuario.click(screen.getByRole("checkbox", { name: "Selecionar Medidor 2" }));
    expect(screen.getByTestId("count").textContent).toBe("0");

    await usuario.click(screen.getByRole("checkbox", { name: "Selecionar todos os itens elegíveis filtrados" }));
    // 12 linhas, índices 0,3,6,9 inelegíveis → 8 elegíveis, inclusive fora da página atual.
    expect(screen.getByTestId("count").textContent).toBe("8");
    expect([...onChange.mock.lastCall![0]].sort()).toEqual(["11", "12", "2", "3", "5", "6", "8", "9"]);

    await usuario.type(screen.getByPlaceholderText("Buscar"), "Medidor 1");
    await usuario.click(screen.getByRole("checkbox", { name: "Selecionar todos os itens elegíveis filtrados" }));
    // Desmarca apenas os filtrados elegíveis (11 e 12); os demais continuam.
    expect(screen.getByTestId("count").textContent).toBe("6");
  });

  it("combina filtros, mostra a contagem, limpa e volta à primeira página", async () => {
    const usuario = userEvent.setup();
    const linhas: Linha[] = Array.from({ length: 12 }, (_, indice) => ({ id: String(indice + 1), nome: `Medidor ${indice + 1}`, valor: BigInt(indice), elegivel: indice % 3 !== 0 }));
    render(
      <TabelaDados
        legenda="Medidores"
        colunas={colunas}
        vazio={<EstadoVazio title="Nada" />}
        filtros={[
          { rotulo: "Elegível", opcoes: [{ value: "yes", rotulo: "Sim" }], predicado: (linha, valor) => linha.elegivel === (valor === "yes") },
          { rotulo: "Par", opcoes: [{ value: "even", rotulo: "Par" }], predicado: (linha) => Number(linha.id) % 2 === 0 }
        ]}
        tamanhoPagina={5}
        chaveLinha={(linha) => linha.id}
        linhas={linhas}
      />
    );
    await usuario.click(screen.getByRole("button", { name: "Próxima página" }));
    await usuario.selectOptions(screen.getByLabelText("Elegível"), "yes");
    await usuario.selectOptions(screen.getByLabelText("Par"), "even");
    // Elegíveis (índice % 3 ≠ 0) e id par: 2, 6, 8, 12.
    expect(screen.getAllByRole("row").slice(1).map((linha) => within(linha).getAllByRole("cell")[0].textContent)).toEqual(["Medidor 2", "Medidor 6", "Medidor 8", "Medidor 12"]);
    expect(screen.getByText("4 de 12")).toBeTruthy();
    await usuario.click(screen.getByRole("button", { name: "Limpar filtros" }));
    expect(screen.getByText("1–5 de 12")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Limpar filtros" })).toBeNull();
  });

  it("exporta todas as linhas filtradas e ordenadas, não só a página atual", async () => {
    const usuario = userEvent.setup();
    const blobs: Blob[] = [];
    Object.assign(URL, { createObjectURL: (blob: Blob) => { blobs.push(blob); return "blob:csv"; }, revokeObjectURL: () => undefined });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const linhas: Linha[] = Array.from({ length: 12 }, (_, indice) => ({ id: String(indice + 1), nome: `Medidor ${indice + 1}`, valor: BigInt(indice), elegivel: true }));
    render(
      <TabelaDados
        legenda="Medidores"
        colunas={colunas}
        vazio={<EstadoVazio title="Nada" />}
        exportarCsv={{ nomeArquivo: "teste", colunas: [{ cabecalho: "ID", value: (linha) => linha.id }, { cabecalho: "Valor", value: (linha) => linha.valor }] }}
        ordenacaoInicial={{ chave: "valor", direcao: "desc" }}
        tamanhoPagina={5}
        chaveLinha={(linha) => linha.id}
        linhas={linhas}
        busca={{ placeholder: "Buscar", texto: (linha) => linha.nome }}
      />
    );
    await usuario.type(screen.getByPlaceholderText("Buscar"), "Medidor 1");
    await usuario.click(screen.getByRole("button", { name: "Exportar para Excel" }));
    const texto = await new Promise<string>((resolve) => {
      const leitor = new FileReader();
      leitor.onload = () => resolve(leitor.result as string);
      leitor.readAsText(blobs[0]);
    });
    expect(texto.trim().split("\r\n")).toEqual(["ID;Valor", "12;11", "11;10", "10;9", "1;0"]);
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toMatch(/^teste-\d{4}-\d{2}-\d{2}\.csv$/);
    click.mockRestore();
  });

  it("no celular: seletor 'Ordenar por' ordena e cada célula leva o rótulo da coluna para o cartão", async () => {
    const usuario = userEvent.setup();
    render(<TabelaSelecionavel />);
    await usuario.selectOptions(screen.getByLabelText("Ordenar por"), "valor:desc");
    expect(screen.getByRole("columnheader", { name: /Valor/ }).getAttribute("aria-sort")).toBe("descending");
    const primeiraLinha = screen.getAllByRole("row")[1];
    expect(within(primeiraLinha).getAllByRole("cell")[2].textContent).toBe((4n * 10n ** 20n).toString());
    expect(within(primeiraLinha).getAllByRole("cell").map((celula) => celula.getAttribute("data-rotulo"))).toEqual(["Selecionar", "Nome", "Valor"]);
    expect(screen.getByRole("table").classList.contains("ui-tabela-responsivo")).toBe(true);
  });

  it("mostra o estado vazio quando não há linhas", () => {
    render(<TabelaDados legenda="Vazio" colunas={colunas} vazio={<EstadoVazio title="Nada aqui" />} chaveLinha={(linha) => linha.id} linhas={[]} />);
    expect(screen.getByText("Nada aqui")).toBeTruthy();
  });

  it("texto curto (data, intervalo) não quebra; frase longa e conteúdo composto quebram normalmente", () => {
    const celulas: Array<Coluna<{ id: string }>> = [
      { chave: "curto", cabecalho: "Curto", renderizar: () => "26/10/2026, 12:04" },
      { chave: "longo", cabecalho: "Longo", renderizar: () => "Correção de segurança na conexão com o Oracle" },
      { chave: "composto", cabecalho: "Composto", renderizar: () => <span>Aguardando</span> }
    ];
    render(<TabelaDados legenda="Quebra" colunas={celulas} vazio="—" chaveLinha={(linha) => linha.id} linhas={[{ id: "1" }]} />);
    expect(screen.getByText("26/10/2026, 12:04").className).toContain("ui-semquebra");
    expect(screen.getByText(/Correção de segurança/).className).not.toContain("ui-semquebra");
    expect(screen.getByText("Aguardando").closest("td")!.className).not.toContain("ui-semquebra");
  });

  it("compararValoresOrdenacao ordena nulos por último", () => {
    expect([3n, null, 1n].sort(compararValoresOrdenacao)).toEqual([1n, 3n, null]);
  });
});

describe("Dialog", () => {
  it("abre com foco interno, fecha com Esc e respeita dismissible=false", async () => {
    const usuario = userEvent.setup();
    const onFechar = vi.fn();
    const { rerender } = render(
      <Dialogo onFechar={onFechar} open title="Confirmar"><button>Interno</button></Dialogo>
    );
    expect(screen.getByRole("dialog", { name: "Confirmar" })).toBeTruthy();
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
    await usuario.keyboard("{Escape}");
    expect(onFechar).toHaveBeenCalledTimes(1);

    rerender(<Dialogo dispensavel={false} onFechar={onFechar} open title="Confirmar"><button>Interno</button></Dialogo>);
    await usuario.keyboard("{Escape}");
    expect(onFechar).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("button", { name: "Fechar" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("não renderiza fechado", () => {
    render(<Dialogo onFechar={() => undefined} open={false} title="X">conteúdo</Dialogo>);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Field", () => {
  it("liga label, obrigatório e erro ao controle", () => {
    render(
      <Campo erro="Campo obrigatório." id="device" rotulo="Device ID" required>
        <input />
      </Campo>
    );
    const entrada = screen.getByLabelText(/Device ID/);
    expect(entrada.getAttribute("aria-invalid")).toBe("true");
    expect((entrada as HTMLInputElement).required).toBe(true);
    expect(entrada.getAttribute("aria-describedby")).toBe("device-error");
    expect(screen.getByText("Campo obrigatório.")).toBeTruthy();
  });

  it("marca campos opcionais", () => {
    render(<Campo id="c" rotulo="Cliente"><input /></Campo>);
    expect(screen.getByText("opcional").className).toBe("ui-opcional");
  });
});

describe("Button", () => {
  it("fica desabilitado durante loading", () => {
    const onClick = vi.fn();
    render(<Botao carregando onClick={onClick}>Enviar</Botao>);
    const button = screen.getByRole("button", { name: "Enviar" });
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
    expect(button.getAttribute("aria-busy")).toBe("true");
  });
});

describe("EstadoTransacao", () => {
  it("diferencia preparada, enviada, confirmada, revertida e erro", () => {
    const { rerender, container } = render(<EstadoTransacao estado={{ fase: "ocioso" }} />);
    expect(container.textContent).toBe("");

    rerender(<EstadoTransacao estado={{ fase: "preparando" }} />);
    expect(screen.getByRole("status").textContent).toContain("Validando operação");
    rerender(<EstadoTransacao estado={{ fase: "enviada", hash: HASH }} />);
    expect(screen.getByRole("status").textContent).toContain(HASH);
    expect(screen.getByRole("status").textContent).not.toContain("confirmada");
    rerender(<EstadoTransacao estado={{ fase: "confirmada", hash: HASH }} />);
    expect(screen.getByRole("status").getAttribute("data-fase")).toBe("confirmada");
    rerender(<EstadoTransacao estado={{ fase: "recusada", hash: HASH, mensagem: "CobrancaJaExiste" }} />);
    expect(screen.getByRole("alert").textContent).toContain("Operação recusada");
    rerender(<EstadoTransacao estado={{ fase: "erro", mensagem: "Carteira recusou." }} />);
    expect(screen.getByRole("alert").textContent).toContain("Carteira recusou.");
    expect(screen.getByRole("alert").textContent).not.toContain("recusada");
  });

  it("isTransacaoEmAndamento só é verdadeiro antes do receipt", () => {
    expect(isTransacaoEmAndamento({ fase: "aguardando-carteira" })).toBe(true);
    expect(isTransacaoEmAndamento({ fase: "confirmando", hash: HASH })).toBe(true);
    expect(isTransacaoEmAndamento({ fase: "confirmada", hash: HASH })).toBe(false);
    expect(isTransacaoEmAndamento({ fase: "erro", mensagem: "x" })).toBe(false);
  });
});

describe("Badge e Notice", () => {
  it("aplicam o tom semântico", () => {
    render(<><Selo tom="alerta">Pendente</Selo><Aviso tom="perigo" title="Falha" /></>);
    expect(screen.getByText("Pendente").className).toContain("ui-tom-alerta");
    expect(screen.getByRole("alert").textContent).toContain("Falha");
  });
});

describe("gráficos", () => {
  it("GraficoBarras rotula valores e mostra lacuna para mês sem leitura", () => {
    render(
      <GraficoBarras
        dados={[
          { chave: "a", rotulo: "jan", value: 1.5, exibicao: "1,500 kWh" },
          { chave: "b", rotulo: "fev", value: null, exibicao: "" },
          { chave: "c", rotulo: "mar", value: 3, exibicao: "3,000 kWh" }
        ]}
        chaveDestaque="c"
        title="Consumo mensal"
        unidade="kWh"
      />
    );
    const svg = screen.getByRole("img");
    expect(svg.getAttribute("aria-label")).toContain("fev: sem leitura");
    expect(svg.querySelectorAll("rect")).toHaveLength(2);
    expect(svg.querySelector(".ui-barra-enfase title")?.textContent).toBe("mar: 3,000 kWh");
    // Sem alternância para tabela: o resumo acessível fica no próprio gráfico.
    expect(screen.queryByText("Ver dados em tabela")).toBeNull();
    expect(document.querySelector("details")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("GraficoDegraus desenha um ponto por leitura", () => {
    render(
      <GraficoDegraus
        dominio={{ comeco: 0, fim: 10, rotuloInicio: "01/03", rotuloFim: "31/03" }}
        pontos={[
          { chave: "1", x: 2, y: 0.1, rotuloX: "02/03", exibicao: "0,100 kWh" },
          { chave: "2", x: 5, y: 0.4, rotuloX: "05/03", exibicao: "0,400 kWh" }
        ]}
        title="Acumulado"
        unidade="kWh"
      />
    );
    expect(screen.getByRole("img").querySelectorAll("circle")).toHaveLength(2);
    expect(screen.getByRole("img").querySelector("path")?.getAttribute("d")).toMatch(/^M .* H .* V /);
  });

  it("GraficoDegraus descreve todos os pontos da série em texto, sem tabela nem controle visual", () => {
    const pontos = [1, 2, 3, 4, 5].map((dia) => ({ chave: `${dia}`, x: dia, y: dia / 10, rotuloX: `0${dia}/03`, exibicao: `0,${dia}00 kWh` }));
    render(<GraficoDegraus dominio={{ comeco: 0, fim: 10, rotuloInicio: "01/03", rotuloFim: "31/03" }} pontos={pontos} title="Acumulado" unidade="kWh" />);
    const svg = screen.getByRole("img");
    const descricao = document.getElementById(svg.getAttribute("aria-describedby")!)!;
    expect(within(descricao).getAllByRole("listitem").map((item) => item.textContent)).toEqual(
      pontos.map((ponto) => `${ponto.rotuloX}: ${ponto.exibicao}`)
    );
    expect(descricao.className).toContain("ui-visualmente-oculto");
    expect(document.querySelector("details")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("MarcaLumen", () => {
  it("usa as cores de cada variante da marca", () => {
    const { container } = render(<><MarcaLumen variante="cliente" /><MarcaLumen size={16} variante="distribuidora" /></>);
    const [cliente, distribuidora] = Array.from(container.querySelectorAll("svg"));
    expect(cliente.querySelector("rect")?.getAttribute("fill")).toBe("#0f3a2b");
    expect(cliente.querySelector("path")?.getAttribute("fill")).toBe("#9fd3b4");
    expect(distribuidora.querySelector("rect")?.getAttribute("fill")).toBe("#1d7a52");
    expect(distribuidora.getAttribute("width")).toBe("16");
    expect(cliente.getAttribute("aria-hidden")).toBe("true");
  });
});
