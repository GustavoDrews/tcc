# @tcc/ui

Design system compartilhado pelos dApps `apps/client` e `apps/distributor`.

- `src/estilos.css`: tokens (verde-floresta/esmeralda, neutros, cores semânticas, tipografia, foco visível) e estilos dos componentes. Cada app importa `@tcc/ui/estilos.css` e define o próprio shell (sidebar clara na distribuidora, navegação superior no cliente, que vira barra inferior no celular).
- Componentes: `Botao`, `Selo`, `Aviso`, `EstadoVazio`, `Metrica`, `CabecalhoPagina`, `Secao`, `Campo`, `Etapas`, `ListaChaveValor`, `Dialogo` (portal, foco preso, Esc), `TabelaDados` (busca, vários filtros combinados, "Limpar filtros", contagem, totais do recorte, ordenação com `bigint`, paginação, seleção, exportação), `EstadoTransacao` (estados de transação; só `confirmada` indica sucesso), `BotaoCopiar` e `Dica` (dica contextual acessível por mouse, teclado e toque; também como prop `info` de `Campo`, `Metrica`, `Secao`, `ListaChaveValor` e das colunas do `TabelaDados`).
- **Exportar para Excel** (`src/csv.ts`, `BotaoExportar`, `TabelaDados.exportarCsv`): CSV gerado no navegador com as linhas **filtradas e ordenadas de todas as páginas**, a partir dos dados já carregados. Nenhuma consulta RPC nem transação. Formato do Excel em pt-BR: BOM UTF-8, `;`, CRLF, decimal com vírgula calculado do `bigint` (`decimalCsv`, sem `number`), datas `dd/mm/aaaa`. Texto que começaria uma fórmula (`= + - @`) ganha `'` na frente. Valores em wei vão como inteiro exato; o Excel mostra números com mais de 15 dígitos de forma aproximada, por isso também há a coluna em ETH.
- Filtros e busca também são locais: mudar filtro, busca ou ordenação não consulta o contrato.
- **Celular (até 720 px):** as tabelas do `TabelaDados` viram cartões (cada célula mostra o rótulo da coluna via `data-rotulo`, inclusive as colunas `prioridade="baixo"`; fora do celular essas colunas continuam visíveis e a tabela rola na horizontal dentro do quadro, para nenhum dado sumir), com um seletor "Ordenar por" no lugar dos cabeçalhos. Botões pequenos e de ícone passam a ter pelo menos 40 px de altura, e os diálogos ocupam a tela com título e ações fixos enquanto o conteúdo rola. Texto mínimo de 12 px.
- Gráficos SVG próprios (`GraficoBarras`, `GraficoDegraus`). Não há alternância para tabela: o `GraficoBarras` resume os valores no `aria-label`, e o `GraficoDegraus` descreve a série completa em uma lista oculta ligada por `aria-describedby`. Ambos rotulam visualmente o ponto em destaque (pico ou última leitura). O valor numérico é usado só na geometria; o texto exibido vem formatado a partir de `bigint`.
- `Quantidade` mostra um valor já formatado com a unidade menor e em cinza (`184,000 kWh`); os gráficos acompanham a largura real do contêiner (`ResizeObserver`), sem faixas vazias nas laterais.
- `Metrica` aceita `size="destaque"` para o número que responde à pergunta principal da tela; `Etapas` marca etapas concluídas com ícone e texto acessível, não só cor.
- `formato.ts`: datas no fuso `America/Sao_Paulo`, mili-unidades → unidade com 3 casas (`formatarMili`, `formatarKwh`) e `formatarValor`, que exibe wei abaixo de 10^12 wei e ETH acima.

Sem `node_modules` próprio: as dependências pares (`react`, `react-dom`, `lucide-react`, `viem`) são resolvidas pelo app. Os testes (`src/**/*.test.ts[x]`) rodam no `npm test` de cada app.

## Cotação ETH/BRL (equivalente informativo)

`src/quote/` exibe, ao lado do valor em ETH, o equivalente aproximado em reais. **A cobrança continua calculada, registrada e paga em ETH**: o valor devido é sempre `valorWei` lido do contrato. A cotação não entra em nenhuma transação, não altera tarifa nem cobrança, não é registrada on-chain e não tem relação com o Oracle de leituras.

- **Fonte:** CoinGecko, acesso público **sem chave**. `GET https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=brl&include_last_updated_at=true&precision=full`. A requisição leva só o par ETH/BRL: nenhuma carteira, cobrança ou consumo. O provedor vê o IP do navegador.
- **Por que sem chave:** a chave Demo vai na URL (`x_cg_demo_api_key`) e ficaria no bundle público. Sem chave não há segredo a proteger nem `VITE_*` nova.
- **Limites do acesso sem chave:** rate limit por IP, compartilhado e sem número publicado. Toda requisição conta, inclusive as que falham. O preço da fonte atualiza a cada ~60 s. É um preço agregado de mercado, não uma cotação executável.
- **Política** (constantes em `ethBrl.ts`):

  | Item | Valor |
  |---|---|
  | Consulta | 1 por app (`ProvedorCotacao` em `main.tsx`), compartilhada por todos os componentes; nova consulta a cada 5 min (≤ 12/h por aba) |
  | Tempo limite | 8 s (`AbortSignal.timeout`) |
  | Falha (HTTP, 429, timeout, rede, resposta inválida) | mantém a última cotação válida; sem retry extra, só no próximo ciclo |
  | Atualizada | `last_updated_at` da fonte com até 15 min |
  | Desatualizada | mais de 15 min: valor exibido com aviso e idade |
  | Indisponível | mais de 1 h, ou nenhuma cotação válida: nenhum valor em R$ é exibido, só o ETH |

  A idade é medida pelo `last_updated_at` informado pela fonte, não pelo horário em que a resposta chegou.
- **Validação:** `ethereum.brl` precisa ser número finito > 0 sem notação exponencial; `last_updated_at`, inteiro > 0 e no máximo 5 min no futuro. Preço ausente, nulo, negativo, zero, string, `NaN`/`Infinity` ou formato inesperado é rejeitado; nunca vira um preço fictício nem zero.
- **Precisão:** sem ponto flutuante na conversão. O preço é guardado em ponto fixo com 8 casas (`parseUnits` do viem → `bigint`); `centavos = round_half_up(valorWei × preçoE8 / 10^24)`. Arredondamento só no final, para 2 casas, formatado em pt-BR (`R$ 1.234,56`). Valor positivo que arredonda a zero aparece como `< R$ 0,01`; é o caso das cobranças do DadosIniciais (13 000–40 500 wei).
- **Tarifa:** `lerEntradaBrl` + `brlPorKwhParaWeiPorWh` sugerem a tarifa em wei/Wh a partir de R$/kWh (referência `TARIFA_REFERENCIA_BRL_POR_KWH = 0,98`). É o único ponto em que a cotação alimenta uma escrita, e só como sugestão revisada pelo owner antes do `setTarifa`. A cobrança continua sendo `consumo × tarifa gravada`, calculada no contrato.
- **Componentes:** `EquivalenteBrl` (linha secundária sob o ETH, com cotação e horário no `title` e em texto para leitor de tela) e `ReferenciaCotacao` (equivalente + cotação de referência + fonte + horário + aviso). Sem provider, ambos mostram "indisponível".
- **Onde aparece:** Cliente: início, tabela de cobranças e segunda via/recibo (no recibo, com a cotação atual, não a da data do pagamento). Distribuidora: visão geral (em aberto/recebido), tabela de cobranças, cobrança individual e total/prévia do lote. A tabela de seleção do lote fica sem R$ por linha.
- **Limitações / roadmap:** se o CoinGecko passar a exigir chave ou remover o CORS (`access-control-allow-origin: *` hoje), a consulta precisa passar por um componente server-side (ex.: rota no RPC Gateway). Hoje não há CSP em `docker/nginx/default.conf`; ao criar uma, `connect-src` precisa incluir `https://api.coingecko.com`, além do RPC.
- **Testes:** `src/quote/ethBrl.test.ts` (conversão, arredondamento, parser, HTTP 429/503/500, timeout, idade) e `src/quote/cotacao.test.tsx` (cache, refresh, fallback, desatualizada/indisponível, acessibilidade) rodam no `npm test` de cada app. A integração (`apps/*/src/**/cotacao.integration.test.tsx`) usa cobranças reais no Anvil efêmero e um provedor HTTP controlado em `127.0.0.1` (`src/test/servidorCotacao.ts`), sem Internet.

## Identidade visual Lumen

- **Nome:** Lumen. Cliente: "Lumen · Portal do Cliente"; distribuidora: "Lumen · Portal da Distribuidora".
- **Símbolo:** raio sólido dentro de um bloco arredondado (`MarcaLumen`, `src/components/Logo.tsx`; viewBox 32×32, `rx=8`). Forma cheia, sem traços finos, para continuar legível em 16 px.
- **Variantes:**

  | Variante | Fundo | Raio | Uso |
  |---|---|---|---|
  | `cliente` | `#0f3a2b` (`--floresta-900`) | `#9fd3b4` (`--menta-300`) | dApp do cliente, segunda via e recibo |
  | `distribuidora` | `#1d7a52` (`--esmeralda-600`) | `#ffffff` | dApp da distribuidora |

- **Tamanho mínimo:** 16 px (favicon). Mantenha ao redor do símbolo uma margem de pelo menos 1/4 do seu tamanho.
- **Favicon:** `apps/<app>/public/favicon.svg` repete o desenho de `MarcaLumen` (mesmo `CAMINHO_RAIO_LUMEN` e cores); ao alterar o símbolo, atualize os três arquivos.
- **Paleta:** tokens de `src/estilos.css` (floresta/esmeralda/menta); a marca não introduz cores novas.

## Tema claro/escuro

- `AlternarTema` (ícone de lâmpada, `lucide-react`): alterna `data-tema="claro" | "escuro"` no `<html>` e salva em `localStorage` (`CHAVE_TEMA = "lumen-tema"`, `src/tema.ts`). Sem preferência salva (ou com armazenamento bloqueado), o tema é o claro. O rótulo e o `title` dizem a ação disponível ("Ativar tema escuro"/"Ativar tema claro").
- Cada `apps/*/index.html` tem um script inline que aplica a preferência antes da primeira pintura (mesma chave), para não piscar o tema errado. `src/tema.test.tsx` executa esse script e confere a chave.
- O tema escuro redefine a paleta (neutros, verdes e cores semânticas) dentro de `@media screen`, então os componentes seguem os mesmos papéis (`--fundo`, `--superficie`, `--tinta`, `--realce`, `--sobre-realce`, `--foco-anel`…). Na impressão vale sempre o tema claro (segunda via/recibo).
- Telas de entrada (`.ui-lancamento`): campo de cor da marca (`--marca-campo`, fixo nos dois temas) à esquerda e a ação à direita.

## Ícones

`lucide-react`, traço 1,75, 18 px na navegação. Destinos: Início `House`, Visão geral `LayoutDashboard`, Consumo `ChartColumn`, Cobranças `ReceiptText`, Medidor(es) `Gauge`, Dispositivos `Fingerprint` (identidade/chaves), tema `Lightbulb`/`LightbulbOff`, carteira `Wallet`, troca de conta `ArrowLeftRight`. O item atual do menu é marcado por traço, peso e cor, não só por cor.

## Tipografia

Inspirada no sistema tipográfico do Sicredi (pares de fonte e hierarquia), sem logotipo nem elementos visuais exclusivos dessa marca.

| Token | Fonte | Uso |
|---|---|---|
| `--fonte-exibicao` | Exo 2 (variável) | títulos de página e seção, números de destaque, marca |
| `--fonte-ui` | Nunito (variável) | texto corrido, navegação, botões, formulários, tabelas |
| `--fonte-sistema` | Calibri, Arial, sans-serif | fallback; Calibri e Arial podem não existir no Linux, por isso termina em `sans-serif` |
| `--fonte-legal` | igual a `--fonte-ui` | textos legais. Monitor Con Pro não é usada: não há arquivo nem licença de distribuição no projeto |
| `--fonte-mono` | monoespaçada do sistema | apenas endereços, hashes e IDs |

- **Carga:** `@fontsource-variable/exo-2` e `@fontsource-variable/nunito` (licença OFL-1.1) são dependências de cada app e importadas no `main.tsx`, porque `@tcc/ui` não tem `node_modules` próprio. Os arquivos são servidos pelo próprio app (sem CDN). Os `@font-face` usam `unicode-range`, então o navegador baixa só os subconjuntos usados (latin/latin-ext cobrem a acentuação do português). `font-display: swap`.
- **Pesos:** eixo `wght` variável; o projeto usa 400–700. Itálico não é importado (sem uso; `font-synthesis: none` impede itálico falso).
- **Algarismos:** as duas fontes têm algarismos tabulares (`font-variant-numeric: tabular-nums`), verificado no Chromium: em Exo 2, "1111" e "0000" medem igual só com `tnum`; em Nunito, os algarismos já têm largura fixa.

## Tokens de contraste, movimento e acabamento

- **Contraste:** `--controle-borda` (bordas de campo, busca, botão secundário), `--grafico-barra`/`--grafico-barra-forte` (gráficos) e `--desativado-fundo`/`--desativado-texto` garantem pelo menos 3:1 (texto: 4,5:1) nos dois temas. `--linha` fica só para divisórias decorativas. `src/contraste.test.ts` lê os tokens do `estilos.css` e falha se um par crítico cair abaixo do mínimo.
- **Movimento:** `--suave-sai`, `--suave-entra-sai`, `--suave-gaveta` e `--dur-pressionar|rapido|base|sobreposicao` (120–240 ms). Só `transform` e `opacity` (mais a altura dos avisos). Hover só com `(hover: hover) and (pointer: fine)`. Com `prefers-reduced-motion` somem deslocamento e escala; opacidade e cor continuam. Ações de teclado (ordenar, paginar, navegar) não animam. O `Dialogo` anima a entrada e fecha de imediato (foco devolvido na hora).
- **Camadas:** `--z-fixo`, `--z-nav`, `--z-sobreposicao`, `--z-tx-doca`. `.ui-tx-doca` coloca o `EstadoTransacao` fixo acima dos diálogos, para o resultado de uma operação ser sempre visível.
- **`Esqueleto`:** moldura de carregamento com texto oculto (`role="status"`). `EstadoVazio` aceita `tom="erro"` para falha de carga, distinto de "nada cadastrado".
- **`plural(n, singular, plural)`:** evita "medidor(es)" na tela.
- **`useMolduraPagina(chave, título)`:** a cada troca de tela atualiza `document.title`, volta ao topo, leva o foco ao `<h1>` (`CabecalhoPagina` o torna focável) e faz o `<main>` entrar em fade.
- **Teclado:** linha clicável do `TabelaDados` (`onCliqueLinha`) é focável e responde a Enter/Espaço; a área de rolagem da tabela é focável.
- Regras escuras só dentro do bloco `@media screen` do início do `estilos.css` (`tema.test.tsx` confere).
