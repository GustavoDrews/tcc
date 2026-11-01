---
name: Lumen
description: Portais de medição e fatura de energia (Cliente e Distribuidora) com cara de livro-razão: verde-floresta, superfícies planas, números em destaque.
colors:
  forest-abyss: "#0b2a1f"
  forest-field: "#0f3a2b"
  forest-deep: "#154c38"
  forest: "#1b5e45"
  emerald: "#1d7a52"
  emerald-bright: "#23925f"
  chart-bar: "#3f9a6c"
  mint: "#9fd3b4"
  mint-wash: "#ddf0e5"
  mint-mist: "#eef7f1"
  ink: "#15201a"
  ink-soft: "#36433b"
  muted: "#5e6b63"
  control-border: "#78867e"
  line-strong: "#c4ccc6"
  line: "#dce2dd"
  tint: "#eaeeea"
  canvas: "#f4f6f4"
  canvas-client: "#f6f7f4"
  surface-muted: "#fafbfa"
  surface: "#ffffff"
  success: "#18693f"
  success-wash: "#e4f3ea"
  warning: "#8a5300"
  warning-wash: "#fcf1d8"
  danger: "#a8251b"
  danger-wash: "#fbe9e7"
  danger-edge: "#c4574d"
  info: "#1f5a85"
  info-wash: "#e7f0f7"
typography:
  display:
    fontFamily: "Exo 2 Variable, Exo 2, Calibri, Arial, sans-serif"
    fontSize: "2rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  headline:
    fontFamily: "Exo 2 Variable, Exo 2, Calibri, Arial, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 650
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  title:
    fontFamily: "Exo 2 Variable, Exo 2, Calibri, Arial, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 650
    lineHeight: 1.3
  body:
    fontFamily: "Nunito Variable, Nunito, Calibri, Arial, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Nunito Variable, Nunito, Calibri, Arial, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    lineHeight: 1.4
  caption:
    fontFamily: "Nunito Variable, Nunito, Calibri, Arial, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.4
rounded:
  sm: "6px"
  md: "8px"
  lg: "12px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  2xl: "24px"
  3xl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.emerald}"
    textColor: "{colors.surface}"
    rounded: "{rounded.md}"
    padding: "0 14px"
    height: "38px"
  button-primary-hover:
    backgroundColor: "{colors.forest-deep}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "0 14px"
    height: "38px"
  button-ghost:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-soft}"
    rounded: "{rounded.md}"
    padding: "0 14px"
    height: "38px"
  button-danger:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.danger}"
    rounded: "{rounded.md}"
    padding: "0 14px"
    height: "38px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "8px 11px"
    height: "38px"
  badge-brand:
    backgroundColor: "{colors.mint-wash}"
    textColor: "{colors.forest-deep}"
    rounded: "{rounded.pill}"
    padding: "4px 9px"
  badge-success:
    backgroundColor: "{colors.success-wash}"
    textColor: "{colors.success}"
    rounded: "{rounded.pill}"
    padding: "4px 9px"
  badge-warning:
    backgroundColor: "{colors.warning-wash}"
    textColor: "{colors.warning}"
    rounded: "{rounded.pill}"
    padding: "4px 9px"
  badge-danger:
    backgroundColor: "{colors.danger-wash}"
    textColor: "{colors.danger}"
    rounded: "{rounded.pill}"
    padding: "4px 9px"
  card-section:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    padding: "18px 20px"
  notice-info:
    backgroundColor: "{colors.info-wash}"
    textColor: "{colors.info}"
    rounded: "{rounded.md}"
    padding: "11px 14px"
  nav-item-current:
    backgroundColor: "{colors.tint}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "40px"
---

# Design System: Lumen

## Overview

**Creative North Star: "O Livro-razão Luminoso"**

Lumen é um registro de consumo que se deixa conferir. A interface tem a sobriedade de um instrumento de medição e de um documento fiscal, sem frieza: verde-floresta profundo na marca, uma única cor de ação (esmeralda), superfícies brancas e planas sobre um fundo quase neutro levemente esverdeado, e números grandes e alinhados que respondem à pergunta de cada tela. O texto é curto, direto e em português; detalhe técnico (hash, bloco, endereço) fica em "Detalhes técnicos", nunca no texto principal.

O sistema serve dois públicos com a mesma linguagem: o cliente residencial (portal leve, navegação inferior no celular) e o funcionário da distribuidora (portal operacional denso, barra lateral). A densidade muda, o vocabulário visual não. A cor vai nos dados e nos estados (badge, destaque de gráfico, item atual), não no cromo; a hierarquia vem de tamanho, peso e espaço.

O sistema recusa o ornamento: sem gradientes, sem sombras em repouso, sem ícones em círculo coloridos, sem animação que não explique uma mudança de estado. O movimento existe para dar continuidade (um diálogo que entra, um aviso que aparece, uma gaveta que desliza) e respeita `prefers-reduced-motion`.

**Key Characteristics:**
- Uma família para a interface (Nunito) e uma para títulos e números de destaque (Exo 2).
- Esmeralda só em ação, seleção atual e dado em destaque; o resto é neutro esverdeado.
- Superfícies planas com borda de 1 px; sombra só no que flutua.
- Controles com borda visível (≥ 3:1); divisórias decorativas em tom mais claro.
- Estado nunca só por cor: ícone, texto, peso ou posição acompanham.
- Tema claro e escuro com os mesmos papéis; contraste conferido por teste automatizado.

## Colors

Uma paleta verde contida sobre neutros esverdeados, com quatro tons semânticos de estado. O verde-floresta carrega a marca; o esmeralda carrega a ação; a menta aparece só como fundo suave.

### Primary
- **Esmeralda** (#1d7a52): botão primário, link, item de navegação atual (ícone), anel de foco interno, destaque de seleção. É a única cor de ação.
- **Esmeralda Viva** (#23925f): variante do esmeralda para foco e realces maiores.
- **Floresta Profunda** (#154c38): hover do botão primário, títulos fortes dentro de selos da marca.
- **Floresta** (#1b5e45): barra de destaque nos gráficos (pico ou última leitura).
- **Campo Floresta** (#0f3a2b): painéis de marca (entrada do portal e logo). Fixo nos dois temas.

### Secondary
- **Barra de Gráfico** (#3f9a6c): barras não destacadas dos gráficos; contraste ≥ 3:1 sobre a superfície, porque o valor é parte do dado.

### Neutral
- **Tinta** (#15201a): texto principal.
- **Tinta Suave** (#36433b): texto secundário forte, rótulos de campo, botão ghost.
- **Neutro Apagado** (#5e6b63): rótulos, textos de apoio, cabeçalho de tabela, placeholder (5,6:1 sobre branco).
- **Borda de Controle** (#78867e): borda de campo, busca, filtro e botão secundário (3,8:1 sobre branco).
- **Linha Forte** (#c4ccc6): borda de elementos não interativos que precisam de mais presença.
- **Linha** (#dce2dd): divisórias e bordas de cartão, decorativas.
- **Tinta Clara** (#eaeeea): fundo de hover e de item atual no menu; fundo de desabilitado.
- **Fundo** (#f4f6f4): página do Distributor. O Cliente usa **Fundo Cliente** (#f6f7f4).
- **Superfície** (#ffffff) e **Superfície Suave** (#fafbfa): cartões, tabelas, diálogos.
- **Menta de Fundo** (#ddf0e5) e **Névoa de Menta** (#eef7f1): selo da marca, linha selecionada, seleção de texto.

### Estados
- **Sucesso** (#18693f sobre #e4f3ea), **Aviso** (#8a5300 sobre #fcf1d8), **Perigo** (#a8251b sobre #fbe9e7, borda #c4574d), **Informação** (#1f5a85 sobre #e7f0f7). Sempre em par texto/fundo, nunca texto colorido sobre branco como único sinal.

### Tema escuro
Mesmos papéis, paleta própria: superfície #141b17, fundo #0d1310, tinta #e8eeea, esmeralda #43c286 (ação) e #62d49d (foco e destaque de gráfico), borda de controle #66766d, barras #2f7d58. O campo da marca continua verde-escuro; no escuro ele clareia levemente (#12301f). Os valores escuros vivem só no bloco `@media screen` do início de `packages/ui/src/estilos.css`; a impressão usa sempre o tema claro.

### Named Rules
**The One Action Color Rule.** Esmeralda marca o que se pode fazer ou o que está selecionado. Não decora cabeçalhos, ícones de seção nem fundos.

**The Control Border Rule.** Todo controle interativo usa a Borda de Controle (≥ 3:1). A Linha (#dce2dd) é só divisória e nunca contorna um campo ou botão.

**The Not By Color Alone Rule.** Badge leva ponto e texto; item de menu atual leva peso maior e ícone na cor de ação; passo concluído leva ícone; violação leva texto "Violação".

## Typography

**Display Font:** Exo 2 Variable (com Calibri, Arial, sans-serif)
**Body Font:** Nunito Variable (com Calibri, Arial, sans-serif)
**Label/Mono Font:** a mesma Nunito; monoespaçada do sistema (`ui-monospace`, 12,5 px) só para hash, endereço e código.

**Character:** Exo 2 dá um traço técnico e geométrico aos títulos e aos números de destaque; Nunito mantém o corpo arredondado e legível em tabelas densas. Ambas são auto-hospedadas (`@fontsource-variable`), sem chamada externa.

### Hierarchy
- **Display** (600, 2rem/32 px, 1.2): o número que responde à pergunta da tela (`Metrica size="destaque"`); 36 px no valor da próxima cobrança do Cliente, 28 px em telas ≤ 560 px.
- **Headline** (650, 1.5rem/24 px, 1.2, -0.01em): título da página (`h1`, focável por rota).
- **Title** (650, 1.0625rem/17 px, 1.3): título de seção e de diálogo (`h2`).
- **Body** (400, 0.9375rem/15 px, 1.5): texto corrido, células de tabela. Descrição de página limitada a 70ch; rodapés a 80ch.
- **Label** (600, 0.8125rem/13 px): rótulo de campo, rótulo de métrica, botão pequeno.
- **Caption** (600, 0.75rem/12 px): cabeçalho de tabela, badge, equivalente em R$. Mínimo absoluto da interface.

### Named Rules
**The Tabular Truth Rule.** Todo número de tabela, métrica e gráfico usa `font-variant-numeric: tabular-nums`; a unidade vem menor e em cinza (`Quantidade`: "184,000 kWh").

**The Display Is For Headings Rule.** Exo 2 aparece em títulos e em números de destaque; botões, rótulos, tabelas e campos são sempre Nunito. A escala é fixa em rem (sem `clamp` na interface de produto).

## Layout

Interface de tarefa: layout estrutural, não fluido. O conteúdo ocupa a largura disponível com margens proporcionais (`clamp(16px, 3.2vw, 56px)` no Cliente; `clamp(20px, 3vw, 56px)` no Distributor), com tetos de 1760 px e 1920 px. Texto longo e formulário têm largura própria (70ch, 420 px).

- **Cliente:** barra superior sticky com marca, navegação por abas (traço de 2 px sob a atual), tema, atualizar e chip da carteira. A partir de 721 px até 1180 px as abas passam a ícone sobre rótulo. Até 720 px a navegação vira barra inferior fixa com cinco destinos rotulados (12 px, safe-area respeitada) e o nome ao lado do logo some abaixo de 420 px.
- **Distributor:** barra lateral fixa de 232 px (marca, navegação, conta com Atualizar e Sair sempre alcançáveis). Até 1024 px vira barra superior de 61 px e o menu abre como gaveta de até 320 px por cima do conteúdo, com fundo escurecido; fecha por Esc, toque fora, navegação e ações.
- **Breakpoints:** celular ≤ 720 px; tablet 721–1024 px; desktop ≥ 1025 px. Entrada (login e boas-vindas) em duas colunas acima de 860 px.
- **Tabelas:** até 720 px cada linha vira um cartão com o rótulo de cada coluna (`data-rotulo`) e o ordenar vira um seletor; acima disso rolam na horizontal dentro do quadro. Nenhuma coluna é escondida: nenhum dado some.
- **Espaço:** base de 4 px (4, 8, 12, 16, 20, 24, 32). Grupos relacionados ficam juntos; seções se separam por 16 px. Alvos de toque de pelo menos 40 px no celular. Campos com 16 px de fonte no celular (evita zoom do iOS). `100dvh` e `env(safe-area-inset-*)` nos elementos fixos.

## Elevation & Depth

Plano por padrão. A profundidade vem de degrau de tom (superfície branca sobre fundo esverdeado) e de borda de 1 px, nunca de sombra em repouso. Sombra aparece só no que flutua sobre o conteúdo: diálogo, gaveta do menu e o aviso de transação fixo.

### Shadow Vocabulary
- **Flutuante** (`box-shadow: 0 24px 64px rgb(11 42 31 / 22%), 0 2px 8px rgb(11 42 31 / 10%)`; no escuro `0 24px 64px rgb(0 0 0 / 55%), 0 2px 8px rgb(0 0 0 / 40%)`): diálogo, gaveta, dock de transação.
- **Fundo do diálogo** (`rgb(11 42 31 / 42%)`, escuro `rgb(0 0 0 / 62%)`): escurece o conteúdo atrás de um diálogo ou da gaveta.

### Named Rules
**The Flat-By-Default Rule.** Superfície em repouso não tem sombra. Se precisa de mais presença, ganha um degrau de tom ou uma borda, não uma sombra.

**The Float Means Overlay Rule.** Só o que realmente cobre o conteúdo (diálogo, gaveta, dock de transação) usa a sombra Flutuante, e fica acima do fundo escurecido (`z-index` 60 para o dock, 50 para o diálogo).

## Shapes

Forma contida e previsível. Raios pequenos e consistentes: 6 px (ícone-botão e itens internos), 8 px (botão, campo, aviso, item de menu), 12 px (seção, diálogo, tabela). Pílula completa (999 px) só em badge e no chip da carteira. Bordas de 1 px; nenhuma borda lateral colorida acima de 1 px em cartão, item de lista ou aviso. O logo é um raio (símbolo `MarcaLumen`, raio de 8 px em 32 px) num quadrado arredondado: verde-floresta com raio menta no Cliente e esmeralda com raio branco no Distributor.

## Components

Contidos, nítidos e previsíveis: estados claros, nada decorativo.

### Buttons
- **Shape:** cantos de 8 px; 38 px de altura (30 px no tamanho pequeno, 40 px no celular); texto de 600.
- **Primary:** fundo esmeralda (#1d7a52), texto branco; hover para floresta profunda (#154c38).
- **Secondary:** fundo branco, borda de controle (#78867e), texto tinta.
- **Ghost:** transparente, texto tinta suave; hover com fundo #eaeeea.
- **Danger:** fundo branco, borda e texto de perigo; hover com fundo de perigo claro.
- **Estados:** `:active` reduz a 97 % em 120 ms; desabilitado usa fundo #eaeeea e texto neutro (não opacidade); `loading` troca o ícone por spinner e mantém o botão desabilitado. Hover só com ponteiro fino.

### Badges
- **Style:** pílula de 12 px, ponto de 6 px na cor do texto + rótulo. Tons: neutro, marca, sucesso, aviso, perigo, informação (par texto/fundo de estado).

### Cards / Containers (Seção)
- **Corner Style:** 12 px.
- **Background:** superfície branca.
- **Shadow Strategy:** nenhuma (ver Elevation).
- **Border:** 1 px `Linha`.
- **Internal Padding:** 18 px × 20 px (16 px no celular); `flush` sem padding para tabelas.

### Inputs / Fields
- **Style:** fundo branco, borda de controle de 1 px, 8 px de raio, 38 px de altura; rótulo acima em 13 px/600; dica e erro em 12,5 px.
- **Focus:** borda esmeralda + anel de 2 px (`rgb(35 146 95 / 22%)`) e contorno global de 2 px (#2f9e6b, ≥ 3:1).
- **Error / Disabled:** erro com borda de perigo e texto de erro abaixo; desabilitado com fundo #eaeeea, texto neutro e sem borda.
- **Opcional:** marcador "opcional" em 12 px cinza ao lado do rótulo, sem parênteses.

### Dica contextual (`Dica`)
- **Forma:** ícone `Info` de 14 px em cinza apagado, alvo de 24 px (32 px com ponteiro grosso) que não desloca o rótulo; o balão é uma superfície flutuante (borda `Linha Forte`, sombra Flutuante, 8 px de raio, 13 px, até 280 px), acima do diálogo e do dock (`z-index` 70).
- **Comportamento:** abre com o mouse após 300 ms (na hora, sem animação, se outra dica acabou de fechar), ao focar pelo teclado e ao tocar; fecha com Esc (sem fechar o diálogo que a contém), toque fora, saída do foco ou novo toque. Fica acima do ícone e vira para baixo sem espaço, sempre dentro da tela.
- **Encaixe:** prop `info` em `Campo`, `Metrica`, `Secao`, item de `ListaChaveValor` e `Coluna` do `TabelaDados`; o ícone fica fora do `<label>` e do `h2`, então o nome do campo e do título não muda.

### Named Rules
**The Visible Essentials Rule.** A dica explica o que é um termo, de onde vem um valor ou o efeito de uma ação. Regra de formato, aviso de perda (ex.: "emita a cobrança antes da troca") e consequência irreversível ficam sempre à vista; a dica nunca é o único lugar de uma instrução obrigatória. Uma dica só aparece onde o perfil já vê o controle ou o dado.

### Navigation
- **Cliente:** abas na barra superior; atual com traço de 2 px, texto tinta e peso 750. Barra inferior no celular com ícone sobre rótulo e traço de 2 px no topo do item atual.
- **Distributor:** itens de 40 px com ícone de 18 px; atual com fundo #eaeeea, peso 750 e ícone esmeralda. Sem barra lateral colorida.
- **Mobile:** barra inferior (Cliente) ou gaveta (Distributor, 240 ms, curva de gaveta).

### Tabelas de dados
- **Style:** cabeçalho de 12 px/600 cinza, linhas separadas por 1 px #eaeeea, sem zebra, números à direita com `tabular-nums`; busca, filtros combinados, contagem, totais do recorte, paginação e exportação para Excel.
- **Estados:** linha clicável é focável e responde a Enter/Espaço; seleção com fundo de menta; vazio mantém a moldura com título e próxima ação.
- **Celular:** cada linha vira cartão rotulado.

### Avisos de transação (signature)
Um aviso fixo (`ui-tx-doca`) no canto inferior mostra a fase da operação: preparando, aguardando, enviada, confirmando, confirmada, recusada ou erro. Só "confirmada" usa o tom de sucesso; as fases em andamento usam informação com spinner. O hash aparece abreviado, com cópia.

## Do's and Don'ts

### Do:
- **Do** usar esmeralda (#1d7a52) só para ação, seleção atual e dado em destaque.
- **Do** dar a todo controle uma borda de 3:1 ou mais (#78867e no claro, #66766d no escuro) e conferir o par no `contrast.test.ts` ao criar um token.
- **Do** manter superfícies planas: branco sobre #f4f6f4, borda de 1 px #dce2dd, sombra só em diálogo, gaveta e dock de transação.
- **Do** mostrar números com `tabular-nums`, alinhados à direita, com a unidade menor e cinza.
- **Do** animar com `transform` e `opacity`, em 120–240 ms, usando `--suave-sai`, `--suave-entra-sai` ou `--suave-gaveta`; ações de teclado (ordenar, paginar, navegar) não animam.
- **Do** gatear o hover com `(hover: hover) and (pointer: fine)` e respeitar `prefers-reduced-motion` (mantém opacidade e cor, remove deslocamento e escala).
- **Do** usar `Esqueleto` para carregamento e `EstadoVazio tom="erro"` para falha de carga: carregando, vazio e erro nunca parecem iguais.
- **Do** escrever em pt-BR direto: botão com verbo, erro com "o que houve + o que fazer", detalhe técnico em "Detalhes técnicos".

### Don't:
- **Don't** introduzir cores novas: a marca é só Floresta, Esmeralda e Menta sobre neutros esverdeados.
- **Don't** usar gradiente, brilho, sombra em repouso, ícone em círculo colorido ou card dentro de card.
- **Don't** usar borda lateral colorida maior que 1 px (item de menu, aviso, cartão).
- **Don't** usar opacidade para desabilitar: o desabilitado tem cores próprias legíveis.
- **Don't** usar `ease-in` nem animação acima de 300 ms; não use `transition: all`.
- **Don't** usar Exo 2 em botão, rótulo, tabela ou campo.
- **Don't** esconder coluna de tabela para caber; no celular a linha vira cartão e a tabela larga rola dentro do quadro.
- **Don't** transmitir estado só por cor, nem tratar interface como autorização: esconder um botão organiza a tela, a API e o contrato decidem.
