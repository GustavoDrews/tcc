# @tcc/ui

Design system compartilhado pelos dApps `apps/client` e `apps/distributor`.

- `src/styles.css`: tokens (verde-floresta/esmeralda, neutros, cores semânticas, tipografia, foco visível) e estilos dos componentes. Cada app importa `@tcc/ui/styles.css` e define o próprio shell (sidebar clara na distribuidora, navegação superior no cliente, que vira barra inferior no celular).
- Componentes: `Button`, `Badge`, `Notice`, `EmptyState`, `Metric`, `PageHeader`, `Section`, `Field`, `Stepper`, `KeyValueList`, `Dialog` (portal, foco preso, Esc), `DataTable` (busca, vários filtros combinados, "Limpar filtros", contagem, totais do recorte, ordenação com `bigint`, paginação, seleção, exportação), `TxStatus` (estados de transação; só `confirmed` indica sucesso), `CopyButton` e `InfoTip` (dica contextual acessível por mouse, teclado e toque; também como prop `info` de `Field`, `Metric`, `Section`, `KeyValueList` e das colunas do `DataTable`).
- **Exportar para Excel** (`src/csv.ts`, `ExportButton`, `DataTable.exportCsv`): CSV gerado no navegador com as linhas **filtradas e ordenadas de todas as páginas**, a partir dos dados já carregados. Nenhuma consulta RPC nem transação. Formato do Excel em pt-BR: BOM UTF-8, `;`, CRLF, decimal com vírgula calculado do `bigint` (`csvDecimal`, sem `number`), datas `dd/mm/aaaa`. Texto que começaria uma fórmula (`= + - @`) ganha `'` na frente. Valores em wei vão como inteiro exato; o Excel mostra números com mais de 15 dígitos de forma aproximada, por isso também há a coluna em ETH.
- Filtros e busca também são locais: mudar filtro, busca ou ordenação não consulta o contrato.
- **Celular (até 720 px):** as tabelas do `DataTable` viram cartões (cada célula mostra o rótulo da coluna via `data-label`, inclusive as colunas `priority="low"`; fora do celular essas colunas continuam visíveis e a tabela rola na horizontal dentro do quadro, para nenhum dado sumir), com um seletor "Ordenar por" no lugar dos cabeçalhos. Botões pequenos e de ícone passam a ter pelo menos 40 px de altura, e os diálogos ocupam a tela com título e ações fixos enquanto o conteúdo rola. Texto mínimo de 12 px.
- Gráficos SVG próprios (`BarChart`, `StepLineChart`). Não há alternância para tabela: o `BarChart` resume os valores no `aria-label`, e o `StepLineChart` descreve a série completa em uma lista oculta ligada por `aria-describedby`. Ambos rotulam visualmente o ponto em destaque (pico ou última leitura). O valor numérico é usado só na geometria; o texto exibido vem formatado a partir de `bigint`.
- `Quantity` mostra um valor já formatado com a unidade menor e em cinza (`184,000 kWh`); os gráficos acompanham a largura real do contêiner (`ResizeObserver`), sem faixas vazias nas laterais.
- `Metric` aceita `size="hero"` para o número que responde à pergunta principal da tela; `Stepper` marca etapas concluídas com ícone e texto acessível, não só cor.
- `format.ts`: datas no fuso `America/Sao_Paulo`, mili-unidades → unidade com 3 casas (`formatMilli`, `formatKwh`) e `formatValue`, que exibe wei abaixo de 10^12 wei e ETH acima.

Sem `node_modules` próprio: as dependências pares (`react`, `react-dom`, `lucide-react`, `viem`) são resolvidas pelo app. Os testes (`src/**/*.test.ts[x]`) rodam no `npm test` de cada app.

## Cotação ETH/BRL (equivalente informativo)

`src/quote/` exibe, ao lado do valor em ETH, o equivalente aproximado em reais. **A cobrança continua calculada, registrada e paga em ETH**: o valor devido é sempre `amountWei` lido do contrato. A cotação não entra em nenhuma transação, não altera tarifa nem cobrança, não é registrada on-chain e não tem relação com o Oracle de leituras.

- **Fonte:** CoinGecko, acesso público **sem chave**. `GET https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=brl&include_last_updated_at=true&precision=full`. A requisição leva só o par ETH/BRL: nenhuma carteira, cobrança ou consumo. O provedor vê o IP do navegador.
- **Por que sem chave:** a chave Demo vai na URL (`x_cg_demo_api_key`) e ficaria no bundle público. Sem chave não há segredo a proteger nem `VITE_*` nova.
- **Limites do acesso sem chave:** rate limit por IP, compartilhado e sem número publicado. Toda requisição conta, inclusive as que falham. O preço da fonte atualiza a cada ~60 s. É um preço agregado de mercado, não uma cotação executável.
- **Política** (constantes em `ethBrl.ts`):

  | Item | Valor |
  |---|---|
  | Consulta | 1 por app (`QuoteProvider` em `main.tsx`), compartilhada por todos os componentes; nova consulta a cada 5 min (≤ 12/h por aba) |
  | Tempo limite | 8 s (`AbortSignal.timeout`) |
  | Falha (HTTP, 429, timeout, rede, resposta inválida) | mantém a última cotação válida; sem retry extra, só no próximo ciclo |
  | Atualizada | `last_updated_at` da fonte com até 15 min |
  | Desatualizada | mais de 15 min: valor exibido com aviso e idade |
  | Indisponível | mais de 1 h, ou nenhuma cotação válida: nenhum valor em R$ é exibido, só o ETH |

  A idade é medida pelo `last_updated_at` informado pela fonte, não pelo horário em que a resposta chegou.
- **Validação:** `ethereum.brl` precisa ser número finito > 0 sem notação exponencial; `last_updated_at`, inteiro > 0 e no máximo 5 min no futuro. Preço ausente, nulo, negativo, zero, string, `NaN`/`Infinity` ou formato inesperado é rejeitado; nunca vira um preço fictício nem zero.
- **Precisão:** sem ponto flutuante na conversão. O preço é guardado em ponto fixo com 8 casas (`parseUnits` do viem → `bigint`); `centavos = round_half_up(amountWei × preçoE8 / 10^24)`. Arredondamento só no final, para 2 casas, formatado em pt-BR (`R$ 1.234,56`). Valor positivo que arredonda a zero aparece como `< R$ 0,01`; é o caso das cobranças do Seed (13 000–40 500 wei).
- **Tarifa:** `parseBrlInput` + `brlPerKwhToWeiPerWh` sugerem a tarifa em wei/Wh a partir de R$/kWh (referência `REFERENCE_TARIFF_BRL_PER_KWH = 0,98`). É o único ponto em que a cotação alimenta uma escrita, e só como sugestão revisada pelo owner antes do `setTariff`. A cobrança continua sendo `consumo × tarifa gravada`, calculada no contrato.
- **Componentes:** `BrlEquivalent` (linha secundária sob o ETH, com cotação e horário no `title` e em texto para leitor de tela) e `QuoteReference` (equivalente + cotação de referência + fonte + horário + aviso). Sem provider, ambos mostram "indisponível".
- **Onde aparece:** Cliente: início, tabela de cobranças e segunda via/recibo (no recibo, com a cotação atual, não a da data do pagamento). Distribuidora: visão geral (em aberto/recebido), tabela de cobranças, cobrança individual e total/prévia do lote. A tabela de seleção do lote fica sem R$ por linha.
- **Limitações / roadmap:** se o CoinGecko passar a exigir chave ou remover o CORS (`access-control-allow-origin: *` hoje), a consulta precisa passar por um componente server-side (ex.: rota no RPC Gateway). Hoje não há CSP em `docker/nginx/default.conf`; ao criar uma, `connect-src` precisa incluir `https://api.coingecko.com`, além do RPC.
- **Testes:** `src/quote/ethBrl.test.ts` (conversão, arredondamento, parser, HTTP 429/503/500, timeout, idade) e `src/quote/quote.test.tsx` (cache, refresh, fallback, desatualizada/indisponível, acessibilidade) rodam no `npm test` de cada app. A integração (`apps/*/src/**/quote.integration.test.tsx`) usa cobranças reais no Anvil efêmero e um provedor HTTP controlado em `127.0.0.1` (`src/test/quoteServer.ts`), sem Internet.

## Identidade visual Lumen

- **Nome:** Lumen. Cliente: "Lumen · Portal do Cliente"; distribuidora: "Lumen · Portal da Distribuidora".
- **Símbolo:** raio sólido dentro de um bloco arredondado (`LumenMark`, `src/components/Logo.tsx`; viewBox 32×32, `rx=8`). Forma cheia, sem traços finos, para continuar legível em 16 px.
- **Variantes:**

  | Variante | Fundo | Raio | Uso |
  |---|---|---|---|
  | `client` | `#0f3a2b` (`--forest-900`) | `#9fd3b4` (`--mint-300`) | dApp do cliente, segunda via e recibo |
  | `distributor` | `#1d7a52` (`--emerald-600`) | `#ffffff` | dApp da distribuidora |

- **Tamanho mínimo:** 16 px (favicon). Mantenha ao redor do símbolo uma margem de pelo menos 1/4 do seu tamanho.
- **Favicon:** `apps/<app>/public/favicon.svg` repete o desenho de `LumenMark` (mesmo `LUMEN_BOLT_PATH` e cores); ao alterar o símbolo, atualize os três arquivos.
- **Paleta:** tokens de `src/styles.css` (forest/emerald/mint); a marca não introduz cores novas.

## Tema claro/escuro

- `ThemeToggle` (ícone de lâmpada, `lucide-react`): alterna `data-theme="light" | "dark"` no `<html>` e salva em `localStorage` (`THEME_STORAGE_KEY = "lumen-theme"`, `src/theme.ts`). Sem preferência salva (ou com armazenamento bloqueado), o tema é o claro. O rótulo e o `title` dizem a ação disponível ("Ativar tema escuro"/"Ativar tema claro").
- Cada `apps/*/index.html` tem um script inline que aplica a preferência antes da primeira pintura (mesma chave), para não piscar o tema errado. `src/theme.test.tsx` executa esse script e confere a chave.
- O tema escuro redefine a paleta (neutros, verdes e cores semânticas) dentro de `@media screen`, então os componentes seguem os mesmos papéis (`--bg`, `--surface`, `--ink`, `--accent`, `--on-accent`, `--focus-ring`…). Na impressão vale sempre o tema claro (segunda via/recibo).
- Telas de entrada (`.ui-entry`): campo de cor da marca (`--brand-field`, fixo nos dois temas) à esquerda e a ação à direita.

## Ícones

`lucide-react`, traço 1,75, 18 px na navegação. Destinos: Início `House`, Visão geral `LayoutDashboard`, Consumo `ChartColumn`, Cobranças `ReceiptText`, Medidor(es) `Gauge`, Dispositivos `Fingerprint` (identidade/chaves), tema `Lightbulb`/`LightbulbOff`, carteira `Wallet`, troca de conta `ArrowLeftRight`. O item atual do menu é marcado por traço, peso e cor, não só por cor.

## Tipografia

Inspirada no sistema tipográfico do Sicredi (pares de fonte e hierarquia), sem logotipo nem elementos visuais exclusivos dessa marca.

| Token | Fonte | Uso |
|---|---|---|
| `--font-display` | Exo 2 (variável) | títulos de página e seção, números de destaque, marca |
| `--font-ui` | Nunito (variável) | texto corrido, navegação, botões, formulários, tabelas |
| `--font-system` | Calibri, Arial, sans-serif | fallback; Calibri e Arial podem não existir no Linux, por isso termina em `sans-serif` |
| `--font-legal` | igual a `--font-ui` | textos legais. Monitor Con Pro não é usada: não há arquivo nem licença de distribuição no projeto |
| `--font-mono` | monoespaçada do sistema | apenas endereços, hashes e IDs |

- **Carga:** `@fontsource-variable/exo-2` e `@fontsource-variable/nunito` (licença OFL-1.1) são dependências de cada app e importadas no `main.tsx`, porque `@tcc/ui` não tem `node_modules` próprio. Os arquivos são servidos pelo próprio app (sem CDN). Os `@font-face` usam `unicode-range`, então o navegador baixa só os subconjuntos usados (latin/latin-ext cobrem a acentuação do português). `font-display: swap`.
- **Pesos:** eixo `wght` variável; o projeto usa 400–700. Itálico não é importado (sem uso; `font-synthesis: none` impede itálico falso).
- **Algarismos:** as duas fontes têm algarismos tabulares (`font-variant-numeric: tabular-nums`), verificado no Chromium: em Exo 2, "1111" e "0000" medem igual só com `tnum`; em Nunito, os algarismos já têm largura fixa.

## Tokens de contraste, movimento e acabamento

- **Contraste:** `--control-border` (bordas de campo, busca, botão secundário), `--chart-bar`/`--chart-bar-strong` (gráficos) e `--disabled-bg`/`--disabled-fg` garantem pelo menos 3:1 (texto: 4,5:1) nos dois temas. `--line` fica só para divisórias decorativas. `src/contrast.test.ts` lê os tokens do `styles.css` e falha se um par crítico cair abaixo do mínimo.
- **Movimento:** `--ease-out`, `--ease-in-out`, `--ease-drawer` e `--dur-press|fast|base|overlay` (120–240 ms). Só `transform` e `opacity` (mais a altura dos avisos). Hover só com `(hover: hover) and (pointer: fine)`. Com `prefers-reduced-motion` somem deslocamento e escala; opacidade e cor continuam. Ações de teclado (ordenar, paginar, navegar) não animam. O `Dialog` anima a entrada e fecha de imediato (foco devolvido na hora).
- **Camadas:** `--z-sticky`, `--z-nav`, `--z-overlay`, `--z-tx-dock`. `.ui-tx-dock` coloca o `TxStatus` fixo acima dos diálogos, para o resultado de uma operação ser sempre visível.
- **`Skeleton`:** moldura de carregamento com texto oculto (`role="status"`). `EmptyState` aceita `tone="error"` para falha de carga, distinto de "nada cadastrado".
- **`plural(n, singular, plural)`:** evita "medidor(es)" na tela.
- **`usePageChrome(chave, título)`:** a cada troca de tela atualiza `document.title`, volta ao topo, leva o foco ao `<h1>` (`PageHeader` o torna focável) e faz o `<main>` entrar em fade.
- **Teclado:** linha clicável do `DataTable` (`onRowClick`) é focável e responde a Enter/Espaço; a área de rolagem da tabela é focável.
- Regras escuras só dentro do bloco `@media screen` do início do `styles.css` (`theme.test.tsx` confere).
