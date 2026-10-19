# @tcc/ui

Design system compartilhado pelos dApps `apps/client` e `apps/distributor`.

- `src/styles.css`: tokens (verde-floresta/esmeralda, neutros, cores semânticas, tipografia, foco visível) e estilos dos componentes. Cada app importa `@tcc/ui/styles.css` e define o próprio shell (sidebar escura na distribuidora, navegação superior no cliente).
- Componentes: `Button`, `Badge`, `Notice`, `EmptyState`, `Metric`, `PageHeader`, `Section`, `Field`, `Stepper`, `KeyValueList`, `Dialog` (portal, foco preso, Esc), `DataTable` (busca, filtro, ordenação com `bigint`, paginação, seleção) e `TxStatus` (estados de transação; só `confirmed` indica sucesso).
- Gráficos SVG próprios (`BarChart`, `StepLineChart`), com rótulo acessível e tabela alternativa. O valor numérico é usado só na geometria; o texto exibido vem formatado a partir de `bigint`.
- `format.ts`: datas no fuso `America/Sao_Paulo`, mili-unidades → unidade com 3 casas (`formatMilli`, `formatKwh`) e `formatValue`, que exibe wei abaixo de 10^12 wei e ETH acima.

Sem `node_modules` próprio: as dependências pares (`react`, `react-dom`, `lucide-react`, `viem`) são resolvidas pelo app. Os testes (`src/*.test.ts[x]`) rodam no `npm test` de cada app.
