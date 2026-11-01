# Projeção de uma família: rede L2 versus chain própria da distribuidora

Complemento de [`estudo-consumo-familias.md`](estudo-consumo-familias.md), escrito em 2026-10-28 para a `v0.24.0` (sem OTA). Pega **uma família** (consumo moderado, 160 kWh/mês, fatura de R$ 166,50 no protótipo) e projeta o custo e o comportamento do mesmo desenho em duas redes: uma **L2 pública** e uma **chain própria** (permissionada, operada pela distribuidora). O Ethereum L1 entra só como referência.

> **Nota (`v0.28.0`).** O gás deste estudo foi medido na `v0.24.0`. O [`simular-mes.cjs`](estudo-familias/simular-mes.cjs) usa hoje a ABI em pt-BR; rodado de novo em 2026-11-01 sobre a `v0.28.0` (papel de operador e nomes em pt-BR), deu leitura +19 a +23 gás (≈0,01 %), cobrança +4, pagamento +3 e implantação +169.862 (o contrato cresceu com o papel de operador); consumo e valores das cobranças saíram idênticos. Os números abaixo continuam os da `v0.24.0` e o [`resultado.json`](estudo-familias/resultado.json) guarda aquela execução, com os nomes de função da época.

O gás de cada transação foi **medido** no `RegistroEnergia` (estudo anterior, §4). Preços de L2, custos de servidor e cotação são **premissas declaradas** (§2). Nada aqui foi medido em L2 real nem em rede privada real. O consumo da família é simulado.

## Resumo

1. **O contrato não muda.** São as mesmas 32 transações por mês (30 `registrarLeitura`, 1 `criarCobranca`, 1 `pagarCobranca`), ~7,70 milhões de gás/mês, ~9,2 KB de estado novo/mês. O que muda é *quem paga* e *quem pode alterar o histórico*.
2. **L2: custo de R$ 1,03 a R$ 20,12 por mês** (0,6% a 12,1% da fatura), com R$ 5,06 (3,0%) no cenário típico. No L1 a 2 gwei seriam R$ 186,41. O custo de **dados publicados no L1** é pequeno perto da execução (7% a 10% do total).
3. **Chain própria: sem taxa por transação.** O custo é de infraestrutura e é **fixo**: com 4 validadores, de R$ 600/mês (premissa). Por família, vai de ~R$ 0,60 (1.000 medidores) a ~R$ 0,0065 (1 milhão). Já com 1.000 medidores fica mais barata que a L2 no cenário otimista (R$ 0,60 contra R$ 1,03).
4. **O custo é só metade da escolha.** Na L2, a ordem do histórico é garantida por uma rede que a distribuidora **não controla**. Na chain própria, quem opera os validadores *pode reescrever o histórico*, o que enfraquece a auditabilidade, justamente o objetivo do TCC.
5. **Meio-termo viável:** chain própria + **âncora periódica** de um hash de bloco numa rede pública. Custa ~R$ 1 a R$ 44 por mês **para a rede inteira** (§6), não por família.

## 1. A família e o que ela gera

Mesma família moderada do estudo anterior: 160 kWh/mês (~222 W médios), tarifa do DadosIniciais (86×10⁹ wei/Wh, ≈ R$ 1,04/kWh), fatura de 0,01376 ETH ≈ **R$ 166,50**.

| Item (mês de 30 dias, envio de 24 h) | Valor |
|---|---:|
| Transações | 32 (30 leituras + 1 cobrança + 1 pagamento) |
| Gás | 7.702.792 (distribuidora 7.613.998; cliente 88.794) |
| Calldata | 9.888 B (30 × 324 + 132 + 36) |
| Estado novo on-chain | ≈ 9,2 KB |

**Projeção acumulada** (sem mudar o intervalo; meses de 31 dias e fevereiro ignorados):

| Horizonte | Transações | Gás | Estado novo |
|---|---:|---:|---:|
| 1 mês | 32 | 7,7 mi | 9,2 KB |
| 12 meses | 384 | 92,4 mi | 110 KB |
| 60 meses (5 anos) | 1.920 | 462,2 mi | 552 KB |

Mais a instalação, uma vez: ~392 mil de gás (`registrarMedidor` com a versão informativa do firmware, `setClienteMedidor`, `provisionarDispositivo` e o excedente da 1ª leitura).

## 2. Premissas

| Premissa | Valor | Origem |
|---|---|---|
| Cotação | 1 ETH = R$ 12.100 | Referência do projeto (não é cotação ao vivo) |
| Gás por transação | 240.236 / 406.918 / 88.794 | Medido no Anvil (Foundry `v1.8.5`) |
| Preço de execução na L2 | 0,01 / 0,05 / 0,2 gwei | Cenários. Fontes secundárias citam Base perto de 0,05 gwei em 2026 (ver Referências) |
| Custo de dados no L1 | R$ 0,00001 / 0,00004 / 0,00015 por byte de calldata | Cenários derivados: ~12 gás/byte × preço do L1, com ou sem blobs, com compressão parcial. **Modelo simplificado**: cada L2 calcula isso de um jeito |
| Validadores da chain própria | 4 (tolerância a 1 falha bizantina em QBFT, 3f+1) | Premissa de projeto |
| Custo por nó | R$ 150/mês (até 10 mil medidores) e R$ 800/mês (100 mil ou mais) | **Chute declarado**, não cotação de provedor |
| Disco | R$ 0,50 por GB/mês por nó; sobrecarga de 3× sobre o estado (blocos, recibos, logs) | Chute declarado |

## 3. Cenário A: L2 pública

Custo = gás de execução × preço L2 + calldata × custo de dados no L1. A distribuidora paga as leituras e a cobrança; o cliente paga o `pagarCobranca`.

### 3.1 Custo por mês e projeção

| Cenário | Preço L2 (gwei) | Dados (R$/B) | Execução | Dados L1 | **Total/mês** | % da fatura | 12 meses | 5 anos |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Otimista | 0,01 | 0,00001 | R$ 0,93 | R$ 0,10 | **R$ 1,03** | 0,6% | R$ 12,37 | R$ 61,86 |
| Típico | 0,05 | 0,00004 | R$ 4,66 | R$ 0,40 | **R$ 5,06** | 3,0% | R$ 60,67 | R$ 303,34 |
| Pessimista | 0,2 | 0,00015 | R$ 18,64 | R$ 1,48 | **R$ 20,12** | 12,1% | R$ 241,49 | R$ 1.207,44 |
| *(L1, 2 gwei)* | 2 | — | — | — | *R$ 186,41* | *112,0%* | *R$ 2.237* | *R$ 11.185* |

Instalação: ~R$ 0,24 (L2 típica) contra ~R$ 9,50 (L1 a 2 gwei).

### 3.2 Sensibilidade ao intervalo de envio (total/mês)

| Intervalo | Leituras/mês | Otimista | Típico | Pessimista |
|---|---:|---:|---:|---:|
| **24 h (padrão)** | **30** | **R$ 1,03** | **R$ 5,06** | **R$ 20,12** |
| 6 h | 120 | R$ 3,94 | R$ 19,30 | R$ 76,82 |
| 1 h | 720 | R$ 23,32 | R$ 114,28 | R$ 454,80 |
| 15 min | 2.880 | R$ 93,11 | R$ 456,22 | R$ 1.815,54 |

Na L2, o envio de 24 h cabe na fatura em qualquer cenário. Uma curva de carga de 15 min só cabe no otimista, e ainda assim consome 56% da fatura. Resolução temporal e custo continuam em tensão, como no estudo anterior. Desde a `v0.24.0` o intervalo é fixo no firmware, então esta tabela vale para um firmware compilado com outro período.

### 3.3 O que a L2 muda além do custo

- **Segurança do registro herdada.** A ordem e a imutabilidade do histórico dependem do protocolo da L2 e do L1, não da distribuidora. É o ganho mais forte para o objetivo de auditabilidade.
- **Dependência do sequenciador.** Hoje as principais L2s têm um sequenciador centralizado. Se ele parar, não há leituras novas. O dispositivo já reenvia o mesmo payload de forma idempotente, então a falha degrada e não corrompe.
- **Cliente precisa de ETH na L2.** O `pagarCobranca` é em ETH. O cliente teria de mover fundos para a L2 (ponte ou exchange). Isso é fricção real para uma família comum e não existe hoje no protótipo (carteira injetada, Anvil).
- **Dados públicos.** Consumo diário por medidor, ligado a um endereço, fica visível para qualquer um. Há implicação de privacidade (LGPD) que o TCC deve registrar como limitação, mesmo que pseudonimizado.
- **Finalidade para o L1.** Leituras são aceitas rápido na L2, mas a finalidade no L1 leva mais tempo. Para faturamento mensal isso não importa.
- **Portabilidade não testada.** Medimos gás no Anvil. Opcodes e custo de armazenamento variam entre L2s (por exemplo, a contabilidade de gás de rollups diferentes). Antes de afirmar qualquer número, é preciso implantar e medir numa testnet da L2 escolhida.

## 4. Cenário B: chain própria da distribuidora

Rede permissionada (por exemplo, Besu ou Geth com QBFT/Clique) em que só a distribuidora e parceiros escolhidos rodam validadores. O gás pode ser zero ou simbólico. O **Anvil do protótipo é a versão mínima disso**: um nó só.

### 4.1 Custo por família/mês

Custo fixo de 4 validadores, mais o disco acumulado no 5º ano, dividido pelo número de medidores:

| Medidores | Custo fixo (4 nós) | Disco/nó no ano 5 | Disco (R$/mês no ano 5) | **Por família/mês** | % da fatura |
|---:|---:|---:|---:|---:|---:|
| 1.000 | R$ 600 | 1,7 GB | R$ 3,31 | **R$ 0,60** | 0,36% |
| 10.000 | R$ 600 | 16,6 GB | R$ 33,12 | **R$ 0,063** | 0,04% |
| 100.000 | R$ 3.200 | 165,6 GB | R$ 331,20 | **R$ 0,035** | 0,02% |
| 1.000.000 | R$ 3.200 | 1.656 GB | R$ 3.312 | **R$ 0,0065** | 0,004% |

O custo é regressivo em escala, e ao contrário da L2 **não depende do número de leituras**. Reduzir o intervalo de 24 h para 15 min praticamente não muda o custo até a capacidade de processamento. O que cresce é disco e CPU, nunca uma taxa por transação.

**Cuidado com a leitura desta tabela.** Os R$ 3.200 para 1 milhão de medidores são um chute: não dimensionei CPU, memória nem a sincronização de nós novos com 1,6 TB de histórico. A conclusão confiável é qualitativa: custo fixo dominado por operação, e não por taxa.

### 4.2 Vazão (1 leitura/dia/medidor)

| Medidores | Tx/s médio | Gás/dia | Ocupação (blocos de 30 M a cada 2 s) |
|---:|---:|---:|---:|
| 1.000 | 0,01 | 0,24 bi | ~0% |
| 100.000 | 1,16 | 24,0 bi | ~1,9% |
| 1.000.000 | 11,6 | 240,2 bi | ~18,5% |

Numa rede em que a distribuidora controla o limite de gás e o tempo de bloco, 1 milhão de medidores cabe com folga (no L1, o mesmo volume consumiria ~74% da capacidade diária, estudo anterior §10). Em picos (todos os medidores enviando na mesma hora) a ocupação instantânea é maior, e a janela rolante de 24 h dilui isso na prática.

### 4.3 O que a chain própria muda além do custo

- **Quem opera, controla.** Se a distribuidora roda todos os validadores, ela pode reiniciar a chain, apagar ou reordenar blocos. Isso derruba a promessa de "registro auditável contra a própria distribuidora". Para o TCC, o texto precisa dizer isso claramente: a auditabilidade seria só contra terceiros (cliente, rede, firmware).
- **Governança como mitigação.** Validadores operados por entes distintos (distribuidora, regulador, associação de consumidores, universidade) devolvem parte da garantia, ao custo de coordenação.
- **Âncora pública (ver §6)** limita o dano: o histórico até o último hash ancorado não pode mais ser reescrito sem detecção.
- **Sem fricção de pagamento.** O pagamento em ETH continua sendo uma demonstração. Na chain própria, a moeda poderia ser simbólica e o pagamento real ocorrer fora da cadeia (PIX, boleto), com o contrato só registrando a quitação. Isso muda o contrato e fica fora do escopo atual.
- **Privacidade.** Os dados ficam dentro de uma rede com acesso controlado, bem melhor para a LGPD do que uma L2 pública.
- **Compatibilidade com o protótipo.** Já é a premissa de hoje (Anvil controlado pelo operador). O contrato e os dApps funcionam sem mudança, trocando RPC e `chainId`.

## 5. Comparação lado a lado (uma família, 24 h)

| Critério | Anvil do protótipo | L2 pública | Chain própria | L1 (referência) |
|---|---|---|---|---|
| Custo/mês por família | R$ 0 + nó | R$ 1,03 a 20,12 | R$ 0,0065 a 0,60 (fixo, rateado) | R$ 186,41 (2 gwei) |
| Escala com o nº de leituras | Não | Sim, linear | Não (só disco e CPU) | Sim, linear |
| Quem pode reescrever o histórico | O operador | Ninguém sozinho | O operador (ou o consórcio) | Ninguém sozinho |
| Dependência externa | Nenhuma | Sequenciador, L1, ponte | Operar os validadores | L1 |
| Privacidade do consumo | Alta | Baixa (público) | Alta (acesso controlado) | Baixa |
| Cliente precisa de ETH | Não (teste) | Sim, na L2 | Opcional | Sim |
| Esforço de operação | Mínimo | Baixo (Oracle + fundos) | Alto (4+ nós, backup, upgrades) | Baixo |
| Adequação ao TCC | Demonstração | Boa para auditabilidade | Boa para custo e privacidade | Inviável |

## 6. Híbrido: chain própria com âncora pública

Em vez de escolher uma só, a distribuidora opera a chain e publica **um hash por dia** (por exemplo, o hash do último bloco ou uma raiz Merkle) numa rede pública. Sobrecarga, calculada para ~60 mil de gás por âncora (premissa):

| Rede da âncora | Custo por mês, **para a rede toda** | Por família (100 mil medidores) |
|---|---:|---:|
| L2 (0,05 gwei) | R$ 1,09 | ~R$ 0,00001 |
| L1 (2 gwei) | R$ 43,56 | ~R$ 0,0004 |

O custo é irrisório e independe do número de medidores. A garantia que se ganha é limitada: ela prova que o histórico *não mudou depois da âncora*, mas não prova que cada leitura é verdadeira (continua valendo a limitação do sensor e da chave na NVS). Também exige que quem audita saiba reconstruir o hash a partir dos dados.

## 7. O que dizer ao professor

- A escolha da rede **não altera nenhuma regra do contrato nem do firmware**. É uma decisão de implantação e de modelo de confiança.
- O problema do L1 é de custo: o desenho cobra **por medidor**, não por kWh, o que penaliza o consumo baixo.
- **L2** resolve o custo (R$ 1 a 20/mês) e preserva a garantia de imutabilidade, mas expõe o consumo e cria atrito com a carteira do cliente.
- **Chain própria** resolve custo, privacidade e escala, mas move a confiança para a distribuidora. Só é defensável para o objetivo de auditabilidade com governança compartilhada e/ou âncora pública.
- A recomendação para o texto do TCC é descrever o protótipo como **chain própria** (o que ele já é) e apontar **chain própria + âncora numa L2** como o caminho de evolução, declarando o que cada opção protege e contra quem.

**Perguntas para levar:**
1. Basta tratar a chain própria como premissa de implantação, ou a banca espera uma comparação com uma L2 real (implantação em testnet e medição de gás)?
2. A auditabilidade "contra a distribuidora" é um requisito do TCC? Se for, a chain própria isolada não atende.
3. O pagamento em ETH continua no escopo se o cliente precisa de fundos na L2?

## 8. Limitações

- **Nenhum número de L2 foi medido.** O gás vem do Anvil; os preços de L2 e o custo de dados no L1 são cenários. Cada L2 contabiliza gás e dados de forma diferente, e o modelo "R$ por byte" é uma simplificação.
- **Fontes de preço fracas.** As referências para o gás em L2 são agregadores e páginas secundárias que divergem entre si. Servem para escolher a faixa, não para afirmar um valor.
- **Custos de servidor são chutes declarados** (R$ 150 e R$ 800 por nó, R$ 0,50/GB). Não houve cotação em provedor nem teste de desempenho de uma chain real com QBFT.
- **Sobrecarga de 3× no disco** (blocos, recibos, logs) é premissa, não medição.
- **Sem custo de pessoal**, monitoramento, backup, segurança e conformidade da chain própria, que na prática são o maior componente.
- **Cotação fixa** em R$ 12.100/ETH; uma variação de cotação escala todos os custos em reais proporcionalmente.
- **Herda as limitações do estudo anterior:** consumo simulado, fatura simplificada, mês de 30 dias, handshake estimado.

## Reprodução

```bash
node docs/estudo-familias/projecao-l2-chain-propria.cjs
```

O script usa os gás e o calldata do [`resultado.json`](estudo-familias/resultado.json) (copiados como constantes) e imprime as tabelas deste documento. Premissas ficam no topo do arquivo.

## Referências

- Gás e calldata medidos: [`estudo-consumo-familias.md`](estudo-consumo-familias.md) §4 e [`estudo-familias/resultado.json`](estudo-familias/resultado.json).
- Contrato e limitações de rede permissionada: [`contrato-inteligente.md`](contrato-inteligente.md) §9; `CLAUDE.md` (Anvil controlado pelo operador).
- Faixa de custo em L2 (fontes secundárias, sem verificação primária; use um painel como L2Fees.info ou os exploradores da rede escolhida para valores reais): [Spark, "The L2 Fee War"](https://www.spark.money/research/ethereum-l2-rollup-fee-war-dynamics); [Parse, Arbitrum vs Base](https://parse.gl/vs/arbitrum-io-vs-base); [The Block, queda das taxas pós-Dencun](https://www.theblock.co/post/282417/tshen@theblock.co).
