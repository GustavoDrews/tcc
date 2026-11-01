import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { BotaoExportar, type ExportacaoCsv } from "./BotaoExportar";
import { Dica } from "./Dica";

export type ValorOrdenacao = string | number | bigint | boolean | null | undefined;

export interface Coluna<Linha> {
  chave: string;
  cabecalho: string;
  // Dica ao lado do cabeçalho (só na tabela; no cartão do celular o rótulo vem do CSS e fica sem ícone).
  info?: ReactNode;
  renderizar: (linha: Linha) => ReactNode;
  valorOrdenacao?: (linha: Linha) => ValorOrdenacao;
  align?: "comeco" | "fim";
  // Coluna secundária: a tabela rola na horizontal dentro do quadro e, no celular, ela aparece nos cartões.
  prioridade?: "baixo";
}

export interface FiltroTabela<Linha> {
  rotulo: string;
  opcoes: Array<{ value: string; rotulo: string }>;
  predicado: (linha: Linha, valor: string) => boolean;
}

export interface SelecaoTabela<Linha> {
  selected: ReadonlySet<string>;
  onChange: (selecionado: Set<string>) => void;
  isSelecionavel: (linha: Linha) => boolean;
  rotuloLinha: (linha: Linha) => string;
}

interface TabelaDadosProps<Linha> {
  legenda: string;
  colunas: Array<Coluna<Linha>>;
  linhas: readonly Linha[];
  chaveLinha: (linha: Linha) => string;
  busca?: { placeholder: string; texto: (linha: Linha) => string };
  // Filtros combinados (E lógico), aplicados localmente sobre as linhas já carregadas.
  filtros?: Array<FiltroTabela<Linha>>;
  // Rodapé com totais das linhas filtradas (todas as páginas).
  resumo?: (visivel: readonly Linha[]) => ReactNode;
  // "Exportar para Excel": CSV das linhas filtradas e ordenadas (todas as páginas), gerado no navegador.
  exportarCsv?: ExportacaoCsv<Linha>;
  selecao?: SelecaoTabela<Linha>;
  tamanhoPagina?: number;
  vazio: ReactNode;
  barra?: ReactNode;
  ordenacaoInicial?: { chave: string; direcao: "asc" | "desc" };
  onCliqueLinha?: (linha: Linha) => void;
  classeLinha?: (linha: Linha) => string | undefined;
}

export function compararValoresOrdenacao(a: ValorOrdenacao, b: ValorOrdenacao): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === "string" && typeof b === "string") return a.localeCompare(b, "pt-BR", { numeric: true });
  // bigint e number comparam corretamente entre si com < e >, sem converter bigint para number.
  return a < b ? -1 : a > b ? 1 : 0;
}

export function TabelaDados<Linha>({
  legenda,
  colunas,
  linhas,
  chaveLinha,
  busca,
  filtros = [],
  resumo,
  exportarCsv,
  selecao,
  tamanhoPagina = 10,
  vazio,
  barra,
  ordenacaoInicial,
  onCliqueLinha,
  classeLinha
}: TabelaDadosProps<Linha>) {
  const [consulta, setConsulta] = useState("");
  const [valoresFiltro, setValoresFiltro] = useState<Record<string, string>>({});
  const [ordenacao, setOrdenacao] = useState(ordenacaoInicial ?? null);
  const [pagina, setPagina] = useState(0);

  const visivel = useMemo(() => {
    const normalizado = consulta.trim().toLowerCase();
    let resultado = linhas.filter((linha) =>
      (!normalizado || !busca || busca.texto(linha).toLowerCase().includes(normalizado))
      && filtros.every((filtro) => !valoresFiltro[filtro.rotulo] || filtro.predicado(linha, valoresFiltro[filtro.rotulo]))
    );
    const coluna = ordenacao && colunas.find((entrada) => entrada.chave === ordenacao.chave);
    if (ordenacao && coluna?.valorOrdenacao) {
      const direcao = ordenacao.direcao === "asc" ? 1 : -1;
      resultado = [...resultado].sort((a, b) => direcao * compararValoresOrdenacao(coluna.valorOrdenacao!(a), coluna.valorOrdenacao!(b)));
    }
    return resultado;
  }, [linhas, consulta, busca, valoresFiltro, filtros, ordenacao, colunas]);
  const filtrando = Boolean(consulta.trim()) || Object.values(valoresFiltro).some(Boolean);

  const quantidadePaginas = Math.max(1, Math.ceil(visivel.length / tamanhoPagina));
  useEffect(() => {
    if (pagina > quantidadePaginas - 1) setPagina(quantidadePaginas - 1);
  }, [pagina, quantidadePaginas]);
  const linhasPagina = visivel.slice(pagina * tamanhoPagina, pagina * tamanhoPagina + tamanhoPagina);

  // "Selecionar todos" considera todas as linhas filtradas e selecionáveis, não só a página atual.
  const selecionaveisVisiveis = selecao ? visivel.filter((linha) => selecao.isSelecionavel(linha)).map(chaveLinha) : [];
  const todosSelecionados = selecionaveisVisiveis.length > 0 && selecionaveisVisiveis.every((chave) => selecao?.selected.has(chave));
  const algunsSelecionados = selecionaveisVisiveis.some((chave) => selecao?.selected.has(chave));

  function alternarOrdenacao(chave: string) {
    setOrdenacao((atual) => atual?.chave === chave
      ? { chave, direcao: atual.direcao === "asc" ? "desc" : "asc" }
      : { chave, direcao: "asc" });
  }

  function alternarTodos() {
    if (!selecao) return;
    const proximo = new Set(selecao.selected);
    for (const chave of selecionaveisVisiveis) {
      if (todosSelecionados) proximo.delete(chave);
      else proximo.add(chave);
    }
    selecao.onChange(proximo);
  }

  function alternarLinha(chave: string) {
    if (!selecao) return;
    const proximo = new Set(selecao.selected);
    if (proximo.has(chave)) proximo.delete(chave);
    else proximo.add(chave);
    selecao.onChange(proximo);
  }

  function limparFiltros() {
    setConsulta("");
    setValoresFiltro({});
    setPagina(0);
  }

  const ordenaveis = colunas.filter((coluna) => coluna.valorOrdenacao);
  const mostrarBarra = Boolean(busca || filtros.length || barra || exportarCsv || ordenaveis.length);
  return (
    <div className="ui-tabela-quebra">
      {mostrarBarra && (
        <div className="ui-tabela-ferramentas">
          {busca && (
            <label className="ui-busca">
              <Search aria-hidden size={16} />
              <span className="ui-visualmente-oculto">Buscar</span>
              <input
                onChange={(evento) => {
                  setConsulta(evento.target.value);
                  setPagina(0);
                }}
                placeholder={busca.placeholder}
                type="search"
                value={consulta}
              />
            </label>
          )}
          {filtros.map((filtro) => (
            <label className="ui-filtro" key={filtro.rotulo}>
              <span className="ui-visualmente-oculto">{filtro.rotulo}</span>
              <select
                onChange={(evento) => {
                  const valor = evento.target.value;
                  setValoresFiltro((atual) => ({ ...atual, [filtro.rotulo]: valor }));
                  setPagina(0);
                }}
                value={valoresFiltro[filtro.rotulo] ?? ""}
              >
                <option value="">{filtro.rotulo}: todos</option>
                {filtro.opcoes.map((opcao) => (
                  <option key={opcao.value} value={opcao.value}>{opcao.rotulo}</option>
                ))}
              </select>
            </label>
          ))}
          {ordenaveis.length > 0 && (
            // No celular o cabeçalho vira cartões e some: a ordenação continua disponível por este seletor.
            <label className="ui-filtro ui-ordenar-celular">
              <span className="ui-visualmente-oculto">Ordenar por</span>
              <select
                onChange={(evento) => {
                  const [chave, direcao] = evento.target.value.split(":");
                  setOrdenacao(chave ? { chave, direcao: direcao as "asc" | "desc" } : null);
                  setPagina(0);
                }}
                value={ordenacao ? `${ordenacao.chave}:${ordenacao.direcao}` : ""}
              >
                <option value="">Ordenar por…</option>
                {ordenaveis.flatMap((coluna) => [
                  <option key={`${coluna.chave}:asc`} value={`${coluna.chave}:asc`}>{coluna.cabecalho} ↑</option>,
                  <option key={`${coluna.chave}:desc`} value={`${coluna.chave}:desc`}>{coluna.cabecalho} ↓</option>
                ])}
              </select>
            </label>
          )}
          {filtrando && (
            <button className="ui-link-botao" onClick={limparFiltros} type="button">Limpar filtros</button>
          )}
          {(barra || exportarCsv) && (
            <div className="ui-tabela-ferramentas-extra">
              {barra}
              {exportarCsv && <BotaoExportar config={exportarCsv} linhas={visivel} />}
            </div>
          )}
          {filtrando && linhas.length > 0 && (
            <span aria-live="polite" className="ui-tabela-contagem">{visivel.length} de {linhas.length}</span>
          )}
        </div>
      )}
      <div className="ui-tabela-rolagem" tabIndex={0}>
        <table className="ui-tabela ui-tabela-responsivo">
          <caption className="ui-visualmente-oculto">{legenda}</caption>
          <thead>
            <tr>
              {selecao && (
                <th className="ui-col-seletor" scope="col">
                  <input
                    aria-label="Selecionar todos os itens elegíveis filtrados"
                    checked={todosSelecionados}
                    disabled={selecionaveisVisiveis.length === 0}
                    onChange={alternarTodos}
                    ref={(elemento) => {
                      if (elemento) elemento.indeterminate = algunsSelecionados && !todosSelecionados;
                    }}
                    type="checkbox"
                  />
                </th>
              )}
              {colunas.map((coluna) => {
                const ativo = ordenacao?.chave === coluna.chave;
                const IconeOrdenacao = !ativo ? ArrowUpDown : ordenacao.direcao === "asc" ? ArrowUp : ArrowDown;
                return (
                  <th
                    aria-sort={ativo ? (ordenacao.direcao === "asc" ? "ascending" : "descending") : undefined}
                    className={[coluna.align === "fim" ? "ui-alinhar-fim" : "", coluna.prioridade === "baixo" ? "ui-col-baixo" : ""].join(" ").trim() || undefined}
                    key={coluna.chave}
                    scope="col"
                  >
                    {coluna.valorOrdenacao ? (
                      <button className="ui-ordenar-botao" onClick={() => alternarOrdenacao(coluna.chave)} type="button">
                        {coluna.cabecalho}
                        <IconeOrdenacao aria-hidden size={13} />
                      </button>
                    ) : coluna.cabecalho}
                    {coluna.info && <Dica rotulo={coluna.cabecalho}>{coluna.info}</Dica>}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {linhasPagina.map((linha) => {
              const chave = chaveLinha(linha);
              const selecionavel = selecao?.isSelecionavel(linha) ?? false;
              return (
                <tr
                  className={[onCliqueLinha ? "ui-fileira-clicavel" : "", selecao?.selected.has(chave) ? "ui-fileira-selecionado" : "", classeLinha?.(linha) ?? ""].join(" ").trim() || undefined}
                  key={chave}
                  onClick={onCliqueLinha ? (evento) => {
                    if ((evento.target as HTMLElement).closest("button, input, a, select, label")) return;
                    onCliqueLinha(linha);
                  } : undefined}
                  onKeyDown={onCliqueLinha ? (evento) => {
                    // Só quando o foco está na própria linha: Enter/Espaço dentro de um botão da linha não a aciona.
                    if (evento.target !== evento.currentTarget || (evento.key !== "Enter" && evento.key !== " ")) return;
                    evento.preventDefault();
                    onCliqueLinha(linha);
                  } : undefined}
                  tabIndex={onCliqueLinha ? 0 : undefined}
                >
                  {selecao && (
                    <td className="ui-col-seletor" data-rotulo="Selecionar">
                      <input
                        aria-label={`Selecionar ${selecao.rotuloLinha(linha)}`}
                        checked={selecao.selected.has(chave)}
                        disabled={!selecionavel}
                        onChange={() => alternarLinha(chave)}
                        type="checkbox"
                      />
                    </td>
                  )}
                  {colunas.map((coluna) => {
                    const conteudo = coluna.renderizar(linha);
                    // Texto curto (data, intervalo, valor) fica numa linha; frases e conteúdo composto quebram normalmente.
                    const curto = typeof conteudo === "string" && conteudo.length <= 32;
                    return (
                      <td
                        className={[coluna.align === "fim" ? "ui-alinhar-fim" : "", coluna.prioridade === "baixo" ? "ui-col-baixo" : "", curto ? "ui-semquebra" : ""].join(" ").trim() || undefined}
                        data-rotulo={coluna.cabecalho}
                        key={coluna.chave}
                      >
                        {conteudo}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {linhasPagina.length === 0 && (
              <tr>
                <td className="ui-tabela-vazio" colSpan={colunas.length + (selecao ? 1 : 0)}>
                  {linhas.length === 0 ? vazio : "Nenhum resultado para a busca ou filtro atual."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {resumo && visivel.length > 0 && <div className="ui-tabela-resumo">{resumo(visivel)}</div>}
      {visivel.length > tamanhoPagina && (
        <nav aria-label={`Paginação de ${legenda}`} className="ui-paginacao">
          <span>
            {pagina * tamanhoPagina + 1}–{Math.min(visivel.length, (pagina + 1) * tamanhoPagina)} de {visivel.length}
          </span>
          <button aria-label="Página anterior" className="ui-icone-botao" disabled={pagina === 0} onClick={() => setPagina(pagina - 1)} type="button">
            <ChevronLeft aria-hidden size={16} />
          </button>
          <span aria-live="polite">Página {pagina + 1} de {quantidadePaginas}</span>
          <button aria-label="Próxima página" className="ui-icone-botao" disabled={pagina >= quantidadePaginas - 1} onClick={() => setPagina(pagina + 1)} type="button">
            <ChevronRight aria-hidden size={16} />
          </button>
        </nav>
      )}
    </div>
  );
}
