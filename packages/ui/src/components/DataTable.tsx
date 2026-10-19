import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search } from "lucide-react";

export type SortValue = string | number | bigint | boolean | null | undefined;

export interface Column<Row> {
  key: string;
  header: string;
  render: (row: Row) => ReactNode;
  sortValue?: (row: Row) => SortValue;
  align?: "start" | "end";
  // Coluna escondida em telas estreitas (a informação continua no detalhe da linha).
  priority?: "low";
}

export interface TableFilter<Row> {
  label: string;
  options: Array<{ value: string; label: string }>;
  predicate: (row: Row, value: string) => boolean;
}

export interface TableSelection<Row> {
  selected: ReadonlySet<string>;
  onChange: (selected: Set<string>) => void;
  isSelectable: (row: Row) => boolean;
  rowLabel: (row: Row) => string;
}

interface DataTableProps<Row> {
  caption: string;
  columns: Array<Column<Row>>;
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  search?: { placeholder: string; text: (row: Row) => string };
  filter?: TableFilter<Row>;
  selection?: TableSelection<Row>;
  pageSize?: number;
  empty: ReactNode;
  toolbar?: ReactNode;
  initialSort?: { key: string; direction: "asc" | "desc" };
  onRowClick?: (row: Row) => void;
  rowClassName?: (row: Row) => string | undefined;
}

export function compareSortValues(a: SortValue, b: SortValue): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === "string" && typeof b === "string") return a.localeCompare(b, "pt-BR", { numeric: true });
  // bigint e number comparam corretamente entre si com < e >, sem converter bigint para number.
  return a < b ? -1 : a > b ? 1 : 0;
}

export function DataTable<Row>({
  caption,
  columns,
  rows,
  rowKey,
  search,
  filter,
  selection,
  pageSize = 10,
  empty,
  toolbar,
  initialSort,
  onRowClick,
  rowClassName
}: DataTableProps<Row>) {
  const [query, setQuery] = useState("");
  const [filterValue, setFilterValue] = useState("");
  const [sort, setSort] = useState(initialSort ?? null);
  const [page, setPage] = useState(0);

  const visible = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    let result = rows.filter((row) =>
      (!normalized || !search || search.text(row).toLowerCase().includes(normalized))
      && (!filterValue || !filter || filter.predicate(row, filterValue))
    );
    const column = sort && columns.find((entry) => entry.key === sort.key);
    if (sort && column?.sortValue) {
      const direction = sort.direction === "asc" ? 1 : -1;
      result = [...result].sort((a, b) => direction * compareSortValues(column.sortValue!(a), column.sortValue!(b)));
    }
    return result;
  }, [rows, query, search, filterValue, filter, sort, columns]);

  const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
  useEffect(() => {
    if (page > pageCount - 1) setPage(pageCount - 1);
  }, [page, pageCount]);
  const pageRows = visible.slice(page * pageSize, page * pageSize + pageSize);

  // "Selecionar todos" considera todas as linhas filtradas e selecionáveis, não só a página atual.
  const selectableVisible = selection ? visible.filter((row) => selection.isSelectable(row)).map(rowKey) : [];
  const allSelected = selectableVisible.length > 0 && selectableVisible.every((key) => selection?.selected.has(key));
  const someSelected = selectableVisible.some((key) => selection?.selected.has(key));

  function toggleSort(key: string) {
    setSort((current) => current?.key === key
      ? { key, direction: current.direction === "asc" ? "desc" : "asc" }
      : { key, direction: "asc" });
  }

  function toggleAll() {
    if (!selection) return;
    const next = new Set(selection.selected);
    for (const key of selectableVisible) {
      if (allSelected) next.delete(key);
      else next.add(key);
    }
    selection.onChange(next);
  }

  function toggleRow(key: string) {
    if (!selection) return;
    const next = new Set(selection.selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    selection.onChange(next);
  }

  const showToolbar = Boolean(search || filter || toolbar);
  return (
    <div className="ui-table-wrap">
      {showToolbar && (
        <div className="ui-table-toolbar">
          {search && (
            <label className="ui-search">
              <Search aria-hidden size={16} />
              <span className="ui-visually-hidden">Buscar</span>
              <input
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(0);
                }}
                placeholder={search.placeholder}
                type="search"
                value={query}
              />
            </label>
          )}
          {filter && (
            <label className="ui-filter">
              <span className="ui-visually-hidden">{filter.label}</span>
              <select
                onChange={(event) => {
                  setFilterValue(event.target.value);
                  setPage(0);
                }}
                value={filterValue}
              >
                <option value="">{filter.label}: todos</option>
                {filter.options.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
          )}
          {toolbar && <div className="ui-table-toolbar-extra">{toolbar}</div>}
        </div>
      )}
      <div className="ui-table-scroll">
        <table className="ui-table">
          <caption className="ui-visually-hidden">{caption}</caption>
          <thead>
            <tr>
              {selection && (
                <th className="ui-col-select" scope="col">
                  <input
                    aria-label="Selecionar todos os itens elegíveis filtrados"
                    checked={allSelected}
                    disabled={selectableVisible.length === 0}
                    onChange={toggleAll}
                    ref={(element) => {
                      if (element) element.indeterminate = someSelected && !allSelected;
                    }}
                    type="checkbox"
                  />
                </th>
              )}
              {columns.map((column) => {
                const active = sort?.key === column.key;
                const SortIcon = !active ? ArrowUpDown : sort.direction === "asc" ? ArrowUp : ArrowDown;
                return (
                  <th
                    aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : undefined}
                    className={[column.align === "end" ? "ui-align-end" : "", column.priority === "low" ? "ui-col-low" : ""].join(" ").trim() || undefined}
                    key={column.key}
                    scope="col"
                  >
                    {column.sortValue ? (
                      <button className="ui-sort-button" onClick={() => toggleSort(column.key)} type="button">
                        {column.header}
                        <SortIcon aria-hidden size={13} />
                      </button>
                    ) : column.header}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {pageRows.map((row) => {
              const key = rowKey(row);
              const selectable = selection?.isSelectable(row) ?? false;
              return (
                <tr
                  className={[onRowClick ? "ui-row-clickable" : "", selection?.selected.has(key) ? "ui-row-selected" : "", rowClassName?.(row) ?? ""].join(" ").trim() || undefined}
                  key={key}
                  onClick={onRowClick ? (event) => {
                    if ((event.target as HTMLElement).closest("button, input, a, select, label")) return;
                    onRowClick(row);
                  } : undefined}
                >
                  {selection && (
                    <td className="ui-col-select">
                      <input
                        aria-label={`Selecionar ${selection.rowLabel(row)}`}
                        checked={selection.selected.has(key)}
                        disabled={!selectable}
                        onChange={() => toggleRow(key)}
                        type="checkbox"
                      />
                    </td>
                  )}
                  {columns.map((column) => (
                    <td
                      className={[column.align === "end" ? "ui-align-end" : "", column.priority === "low" ? "ui-col-low" : ""].join(" ").trim() || undefined}
                      data-label={column.header}
                      key={column.key}
                    >
                      {column.render(row)}
                    </td>
                  ))}
                </tr>
              );
            })}
            {pageRows.length === 0 && (
              <tr>
                <td className="ui-table-empty" colSpan={columns.length + (selection ? 1 : 0)}>
                  {rows.length === 0 ? empty : "Nenhum resultado para a busca ou filtro atual."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {visible.length > pageSize && (
        <nav aria-label={`Paginação de ${caption}`} className="ui-pagination">
          <span>
            {page * pageSize + 1}–{Math.min(visible.length, (page + 1) * pageSize)} de {visible.length}
          </span>
          <button aria-label="Página anterior" className="ui-icon-button" disabled={page === 0} onClick={() => setPage(page - 1)} type="button">
            <ChevronLeft aria-hidden size={16} />
          </button>
          <span aria-live="polite">Página {page + 1} de {pageCount}</span>
          <button aria-label="Próxima página" className="ui-icon-button" disabled={page >= pageCount - 1} onClick={() => setPage(page + 1)} type="button">
            <ChevronRight aria-hidden size={16} />
          </button>
        </nav>
      )}
    </div>
  );
}
