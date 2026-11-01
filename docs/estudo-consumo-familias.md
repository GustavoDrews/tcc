# Estudo de caso: um mês de operação para três perfis de consumo

Estudo feito em 2026-10-23 sobre o código da `main` depois da `v0.23.0` e **refeito em 2026-10-28 para a `v0.24.0`**, sem a atualização remota de firmware (OTA): o gás foi remedido com o contrato novo (leitura 1,8% mais barata, implantação 29% menor) e a consulta de configuração do medidor deixou de usar a blockchain para firmware. Ele responde, para três famílias com consumo baixo, moderado e alto:

> **Nota (`v0.28.0`).** O gás deste estudo foi medido na `v0.24.0`. O [`simular-mes.cjs`](estudo-familias/simular-mes.cjs) usa hoje a ABI em pt-BR; rodado de novo em 2026-11-01 sobre a `v0.28.0` (papel de operador e nomes em pt-BR), deu leitura +19 a +23 gás (≈0,01 %), cobrança +4, pagamento +3 e implantação +169.862 (o contrato cresceu com o papel de operador); consumo e valores das cobranças saíram idênticos. Os números abaixo continuam os da `v0.24.0` e o [`resultado.json`](estudo-familias/resultado.json) guarda aquela execução, com os nomes de função da época.

- **quando** cada coisa acontece ao longo de um mês (medição, envio, transação, cobrança, pagamento);
- **quantas vezes** o medidor se comunica e quantas transações vão para a blockchain;
- **quanto gás** cada transação consome e **quanto isso custaria** em taxas de rede em diferentes redes;
- como o resultado muda com o intervalo de envio e com a escala.

Os valores de gás foram **medidos** no `RegistroEnergia` real. Os custos em reais são **cenários** calculados a partir desses valores, com preço de gás e cotação do ETH como premissas declaradas (§2.3). Nada aqui é medição de hardware: os perfis de consumo são simulados (o medidor real só tem calibração de bancada, desde 2026-10-27, e não mediu essas famílias).

## Resumo

1. **O número de transações não depende do consumo.** Com o envio padrão de 24 h, cada medidor gera **30 transações `registrarLeitura` por mês**, mais **1 `criarCobranca`** e **1 `pagarCobranca`**, nas três famílias. O gás de cada leitura foi praticamente o mesmo nas três (240.212 a 240.236 gás): o valor de `energiaWh` só muda poucos bytes do calldata.
2. **O custo de rede é fixo por medidor: ~7,70 milhões de gás por mês.** Desse total, 93,6% são as 30 leituras, 5,3% a cobrança e 1,2% o pagamento. A distribuidora (Oracle e owner) paga 98,8% do gás e o cliente só o `pagarCobranca`.
3. **Por ser fixo, o custo é regressivo.** A 0,5 gwei (Ethereum L1 em dia calmo), a taxa de rede seria R$ 46,60 por mês: **56% da fatura** da família de baixo consumo (R$ 83,25), 28% da moderada e 10% da alta. A 2 gwei, passa da fatura das famílias baixa e moderada.
4. **Ethereum L1 é inviável para este desenho.** Uma rede com gás perto de 0,01 gwei, ordem de grandeza de uma L2, ou uma rede permissionada como o Anvil do protótipo, deixa o custo em ~R$ 0,93 por medidor por mês (1,1% a 0,2% da fatura). O roadmap do TCC já usa uma rede controlada pelo operador.
5. **Quase toda a comunicação do medidor é a consulta da trava de violação, não a leitura.** São 8.640 `POST /config-dispositivo` por mês (a cada 5 min) contra 30 `POST /leituras`. Isso dá 99,7% das requisições HTTPS e a maior parte do tráfego estimado (~30 MB/mês). Sem o OTA, cada consulta custa 2 consultas RPC de leitura ao Oracle (antes eram ~6), ou ~17,6 mil por medidor por mês.
6. **O intervalo de envio é o principal parâmetro de custo.** O custo cresce linearmente com o número de leituras: 1 h custaria 22,5 vezes o padrão de 24 h, e 1 min, 1.347 vezes.

## 1. Perfis das famílias

Os perfis são ilustrativos. O moderado foi escolhido perto da média residencial brasileira, que fontes secundárias atribuem à EPE como cerca de 160 kWh/mês por unidade (2023). O valor não foi conferido na publicação original da EPE (ver §11).

| Família | Consumo (kWh/mês) | Potência média | Perfil ilustrativo |
|---|---:|---:|---|
| Baixo consumo | 80 | 111 W | 1 a 2 pessoas; geladeira, iluminação LED, TV; pouco ou nenhum aquecimento elétrico |
| Consumo moderado | 160 | 222 W | 3 a 4 pessoas; geladeira, chuveiro elétrico, máquina de lavar, eletrônicos |
| Consumo alto | 450 | 625 W | Casa maior; ar-condicionado e chuveiro elétrico frequentes, mais equipamentos de alta potência |

Potência média = consumo ÷ 720 h. Na simulação, o consumo diário varia ±20% em torno da média (função senoidal determinística), e o total do mês fecha em 80,2, 160,0 e 448,7 kWh.

**Fatura do protótipo** (tarifa do DadosIniciais, 86×10⁹ wei/Wh, ≈ R$ 1,04/kWh com ETH a R$ 12.100):

| Família | Consumo | Valor on-chain | Equivalente |
|---|---:|---:|---:|
| Baixo | 80 kWh | 0,00688 ETH | R$ 83,25 |
| Moderado | 160 kWh | 0,01376 ETH | R$ 166,50 |
| Alto | 450 kWh | 0,03870 ETH | R$ 468,27 |

A fatura do protótipo é só `consumo × tarifa única`. Ela não modela custo de disponibilidade, bandeiras tarifárias, tributos nem contribuição de iluminação pública, que existem na fatura real de uma distribuidora.

## 2. Método

### 2.1 Simulação no contrato real

O script [`estudo-familias/simular-mes.cjs`](estudo-familias/simular-mes.cjs) faz o seguinte:
- implanta o `RegistroEnergia` compilado em `contracts/out` num Anvil efêmero;
- cadastra três medidores (um por família) com a versão informativa do firmware, cliente e tarifa;
- provisiona a chave do dispositivo;
- envia as leituras consolidadas diárias de **dois meses** pelo mesmo `registrarLeitura` que o Oracle usa;
- cria e paga as cobranças;
- no primeiro mês da família moderada, cancela a cobrança e refatura o período.

Ele grava o gás (`gasUsed` do recibo) e o tamanho do calldata de cada transação. O resultado bruto está em [`estudo-familias/resultado.json`](estudo-familias/resultado.json).

Usamos o **segundo mês** como regime permanente, porque a primeira escrita de um medidor e a primeira cobrança custam mais (§4).

Para reproduzir (nunca no Anvil de desenvolvimento em 8545):

```bash
cd contracts && forge build && cd ..
anvil --port 18549 &
URL_RPC=http://127.0.0.1:18549 node docs/estudo-familias/simular-mes.cjs docs/estudo-familias/resultado.json
```

### 2.2 Cadência e comunicação

A cadência e a comunicação vieram do código, não de medição no ESP32:
- `firmware/esp32/src/config.h`: medição a cada 5 s (firmware `1.4.0`), checkpoint na NVS a cada 5 min, envio a cada 24 h e consulta da trava de violação a cada 5 min;
- `firmware/esp32/src/transporte.cpp`: cada requisição abre uma conexão nova (`Connection: close`);
- `services/oracle/src/servidor.ts` e `blockchain.ts`: as consultas RPC feitas por requisição.

O tamanho do handshake mTLS foi **medido parcialmente**. Um `openssl s_client` contra o Oracle local (TLS 1.3, sem certificado de cliente) leu 2.060 bytes do servidor. A parte do dispositivo foi **estimada**, a partir do tamanho dos certificados P-256 de desenvolvimento (§7).

### 2.3 Premissas de custo

- **Cotação:** 1 ETH = R$ 12.100, a referência usada no projeto em out/2026 (DadosIniciais e READMEs). Não é cotação ao vivo.
- **Preço do gás:** cenários de 0,01 a 30 gwei. Não medimos o preço de nenhuma rede pública.
  - **0,5 a 30 gwei** representam o Ethereum L1, de um dia calmo até um pico. Fontes secundárias relatam médias de ~2,7 gwei em 2025 e picos acima de 20 gwei.
  - **0,01 a 0,1 gwei** é a ordem de grandeza da *execução* numa L2. Uma L2 cobra também uma taxa de dados publicados no L1, que não modelamos, e algumas medem o gás de outra forma. Por isso esses valores são indicativos.
- **Anvil local ou VPS:** o gás é pago com ETH de teste, sem custo monetário. O custo real é operar o nó.
- **Fórmula:** custo (R$) = gás × preço (gwei) × 10⁻⁹ × 12.100.

## 3. Linha do tempo de um mês

O período de envio é **rolante**: a leitura sai 24 h depois da última confirmada, na mesma hora do dia em que o medidor enviou pela primeira vez, e não à meia-noite. Num mês de 30 dias:

| Quando | Onde | O que acontece | Rede | Blockchain |
|---|---|---|---|---|
| A cada 5 s | ESP32 | Mede V, I, P e FP (4.000 amostras/canal) e soma `P·Δt` ao contador em RAM | — | — |
| A cada 5 min | ESP32 | Grava o contador na NVS (limita a perda num reset) | — | — |
| 30 s após o boot e a cada 5 min | ESP32 → Oracle | `POST /config-dispositivo`: o Oracle lê a trava de violação do contrato e o devolve | 1 HTTPS mTLS | Só leitura (2 `eth_call`) |
| Dia 1 a dia 30, a cada 24 h | ESP32 → Oracle → contrato | `POST /leituras` assinado (Ed25519). O Oracle valida e envia `registrarLeitura` | 1 HTTPS mTLS | **1 transação** (Oracle paga) |
| Fechamento do mês | Distribuidora → contrato | `criarCobranca` da leitura de abertura (fim do mês anterior) até a última do mês, pelo lote ou individual | — | **1 transação** (owner paga) |
| Até o vencimento | Cliente → contrato | `pagarCobranca` com o valor exato em ETH, repassado ao owner na mesma transação | — | **1 transação** (cliente paga) |

As leituras de cada mês são as de índice `k` a `k + 30`. A leitura de fechamento de um mês é a de abertura do seguinte: cobranças adjacentes compartilham só essa leitura (`[início, fim)`, `docs/contrato-inteligente.md` §4.6). Um mês de 31 dias tem 31 leituras, e fevereiro tem 28 ou 29.

## 4. Gás medido por transação

O gás é o mesmo para as três famílias. A tabela mostra o regime (2º mês) e, entre parênteses, a primeira ocorrência quando ela difere:

| Transação | Quem envia | Gás | Calldata | Frequência |
|---|---|---:|---:|---|
| `registrarLeitura` | Oracle | 240.236 (1ª do medidor: 308.636) | 324 B | 30/mês |
| `criarCobranca` | Owner | 406.918 (1ª cobrança: 438.306) | 132 B | 1/mês |
| `pagarCobranca` | Cliente | 88.794 | 36 B | 1/mês |
| `cancelarCobranca` | Owner | 69.551 | 132 B | eventual |
| `criarCobranca` depois de cancelar | Owner | 404.106 | 132 B | eventual |
| `provisionarDispositivo` (ativação) | Oracle | 79.060 | 68 B | uma vez por dispositivo |
| `registrarMedidor` (com a versão informativa do firmware) + `setClienteMedidor` | Owner | 196.310 + 48.614 | — | uma vez por medidor |
| Implantação do contrato | Owner | 2.836.846 | — | uma vez |

**Por que a leitura custa ~240 mil de gás:**
- Cada `Leitura` ocupa 9 slots novos de armazenamento: 5 `uint256`, `fatorPotencia`, `sequencia`, `violacaoDetectada` e `hashDados`. Um slot novo custa ~22 mil de gás.
- O estado do medidor é atualizado (última `sequencia`, `timestamp` e `energiaWh`).
- Dois eventos são emitidos (`LeituraRegistrada` e `ResumoEnergiaRegistrado`).

A diferença entre as leituras foi de no máximo 24 gás, porque um `energiaWh` maior troca bytes zero por bytes não zero no calldata. O custo de *execução* é idêntico.

Sem o catálogo de firmware, `registrarLeitura` não lê mais o firmware autorizado nem o código em execução (menos leituras de armazenamento frio), e o contrato fica 29% menor na implantação. O `criarCobranca` do segundo mês custa o mesmo para a família moderada, que tem uma cobrança cancelada no histórico: a cobrança começa na marca d'água de cobranças ativas, então o contrato não percorre o histórico.

## 5. Contagem mensal por medidor

| Item | Quantidade/mês | Observação |
|---|---:|---|
| Medições locais | 518.400 | 1 a cada 5 s, sem rede |
| Checkpoints na NVS | 8.640 | Desgaste de flash controlado: mínimo de 1 min (`static_assert`) |
| `POST /config-dispositivo` | 8.640 (+1 por boot) | 99,65% das requisições HTTPS do medidor |
| `POST /leituras` | 30 | +1 por violação (imediato) e reenvios em falha (§6) |
| Handshakes mTLS completos | 8.670 | Sem reuso de conexão |
| Consultas `eth_call` do Oracle | ~17.640 | 2 por `/config-dispositivo` (17.280: `medidorDoDispositivo` e `getMedidor`) + ~12 por leitura, com simulação, envio e recibo (~360) |
| **Transações on-chain** | **32** | 30 `registrarLeitura` + 1 `criarCobranca` + 1 `pagarCobranca` |
| Gás total | 7.702.792 | Distribuidora 7.613.998, cliente 88.794 |

Os números são os mesmos para as três famílias. A contagem de `eth_call` vem da leitura do código (`getEstadoMedidorPorDispositivo` e, na leitura, `garantirOracleAutorizado`, simulação, envio e espera do recibo) e varia com o polling do recibo.

## 6. Custo em taxas de rede

### 6.1 Por medidor por mês

| Rede / preço do gás | Leituras (30×) | `criarCobranca` | `pagarCobranca` | **Total/mês** |
|---|---:|---:|---:|---:|
| Anvil do protótipo (ETH de teste) | R$ 0 | R$ 0 | R$ 0 | **R$ 0** + operação do nó |
| 0,01 gwei (ordem de L2, só execução) | R$ 0,87 | R$ 0,05 | R$ 0,01 | **R$ 0,93** |
| 0,1 gwei | R$ 8,72 | R$ 0,49 | R$ 0,11 | **R$ 9,32** |
| 0,5 gwei (L1, dia calmo) | R$ 43,60 | R$ 2,46 | R$ 0,54 | **R$ 46,60** |
| 2 gwei (L1 típico em 2025) | R$ 174,41 | R$ 9,85 | R$ 2,15 | **R$ 186,41** |
| 10 gwei | R$ 872,06 | R$ 49,24 | R$ 10,74 | **R$ 932,04** |
| 30 gwei (L1 congestionado) | R$ 2.616,17 | R$ 147,71 | R$ 32,23 | **R$ 2.796,11** |

### 6.2 Taxa de rede como fração da fatura

| Preço do gás | Baixo (R$ 83,25) | Moderado (R$ 166,50) | Alto (R$ 468,27) |
|---|---:|---:|---:|
| 0,01 gwei | 1,1% | 0,6% | 0,2% |
| 0,1 gwei | 11,2% | 5,6% | 2,0% |
| 0,5 gwei | 56,0% | 28,0% | 10,0% |
| 2 gwei | 223,9% | 112,0% | 39,8% |
| 10 gwei | 1.119,6% | 559,8% | 199,0% |

A família de baixo consumo gera o mesmo custo de rede que a de alto consumo, com uma fatura 5,6 vezes menor. Qualquer repasse desse custo à fatura pesaria mais justamente sobre quem consome menos.

### 6.3 Quem paga

| Parte | Transações/mês | Gás/mês | A 0,01 gwei | A 2 gwei |
|---|---|---:|---:|---:|
| Distribuidora: Oracle (leituras) e owner (cobrança) | 31 | 7.613.998 | R$ 0,92 | R$ 184,26 |
| Cliente (pagamento) | 1 | 88.794 | R$ 0,01 | R$ 2,15 |

O cliente paga a fatura **mais** a taxa do `pagarCobranca`. A 2 gwei, isso acrescenta 2,6% à fatura baixa e 0,5% à alta.

## 7. Volume de dados e armazenamento

**Por requisição HTTPS (estimativa):**
- **Handshake:** ~2,1 KB do servidor (medido: certificado P-256 + TLS 1.3) e ~0,9 a 1 KB do dispositivo (estimado: ClientHello, certificado P-256 do dispositivo de ~0,5 KB e `CertificateVerify`).
- **`/leituras`:** corpo JSON de 337 B (exemplo do protocolo com assinatura de 64 bytes) mais ~110 B de cabeçalhos, e resposta de ~0,25 KB.
- **`/config-dispositivo`:** pedido de 2 B (`{}`) mais cabeçalhos e resposta de ~53 B (`{"success":true,"idMedidor":"4","violacaoDetectada":false}`) mais cabeçalhos.
- **Total:** ~3,5 a 4 KB por requisição, sem contar o overhead de TCP/IP.

**Por mês:** cerca de 8.670 × ~3,5 KB ≈ **30 MB**, dos quais só ~0,1 MB são as leituras. O resto é a consulta da trava de violação. Isso pesa para um plano de dados móvel (NB-IoT/LTE-M) e para a bateria, se o medidor algum dia não for alimentado pela rede.

**Crescimento do estado on-chain (por medidor):**

| Estrutura | Slots | Bytes | Por mês |
|---|---:|---:|---:|
| `Leitura` | 9 | 288 B | 30 × 288 B = 8,6 KB |
| `Cobranca` + índices (`idsCobrancasDoMedidor`, `idsCobrancasDoCliente`) + chave de período | 15 + 2 + 1 | 576 B | 0,6 KB |
| **Total** | | | **≈ 9,2 KB/mês ≈ 110 KB/ano** |

Nada é apagado (decisão de auditabilidade), então o estado cresce linearmente. Com 1 milhão de medidores, seriam ~9,2 GB de estado novo por mês. Numa rede pública isso é inviável; num nó próprio exige planejamento de disco e de arquivamento (`docs/contrato-inteligente.md` §9 já recomenda manter o histórico em eventos ou num indexador em escala).

## 8. Eventos ocasionais

| Evento | Comunicação extra | Transações extras | Gás extra | A 0,01 / 2 gwei |
|---|---|---|---:|---:|
| Violação detectada | 1 `POST /leituras` imediato | 1 `registrarLeitura` | 240.236 | R$ 0,03 / R$ 5,81 |
| Cobrança errada: cancelar e refaturar | — | `cancelarCobranca` + `criarCobranca` | 473.657 | R$ 0,06 / R$ 11,46 |
| Falha de rede ou RPC (502/504) | Reenvio do **mesmo** payload a cada 10 s | 0: o Oracle reconcilia pelo `hashDados` e não duplica | 0 | — |
| Rejeição definitiva (409/422) | Novo payload após 5 min | Só se o novo for aceito | — | — |
| Instalação do medidor | Ativação (token + CSR) | `registrarMedidor` (com a versão informativa do firmware), `setClienteMedidor`, `provisionarDispositivo` e a 1ª leitura | 323.984, mais 68.400 a mais na 1ª leitura | uma vez |

## 9. Sensibilidade ao intervalo de envio

Desde a `v0.24.0` o intervalo de envio é fixo no firmware (`INTERVALO_ENVIO_MS`, 24 h): a distribuidora não propõe mais outro período pelo dApp, e o contrato não guarda o intervalo. A tabela abaixo vale para um firmware compilado com outro período (por exemplo, para demonstração). O custo de rede é quase todo proporcional ao número de leituras:

| Intervalo | Leituras/mês | Gás/mês | A 0,01 gwei | A 2 gwei | Granularidade da auditoria |
|---|---:|---:|---:|---:|---|
| 1 min | 43.200 | 10,38 bi | R$ 1.255,82 | R$ 251.164 | Curva de carga quase contínua |
| 15 min | 2.880 | 692 mi | R$ 83,78 | R$ 16.755,48 | Curva de carga típica de medição inteligente |
| 1 h | 720 | 173,5 mi | R$ 20,99 | R$ 4.197,87 | Perfil horário |
| 6 h | 120 | 29,3 mi | R$ 3,55 | R$ 709,64 | Manhã, tarde, noite e madrugada |
| **24 h (padrão)** | **30** | **7,70 mi** | **R$ 0,93** | **R$ 186,41** | Consumo diário |
| 7 dias | ~4,3 | 1,53 mi | R$ 0,18 | R$ 36,91 | Só semanal; cobrança fecha na semana |

Um intervalo maior não reduz a segurança da leitura: cada envio continua assinado e a violação continua imediato. O que se perde é **resolução temporal**. Com 7 dias, uma cobrança mensal só fecha numa leitura semanal, e a curva de consumo fica sem detalhe. O padrão de 24 h equilibra custo e auditoria diária.

## 10. Escala

Cada `registrarLeitura` consome ~240 mil de gás:

| Limite de gás do bloco (premissa) | Leituras por bloco | Leituras por dia (bloco de 12 s) |
|---|---:|---:|
| 30 M (padrão do Anvil) | 124 | 0,89 milhão |
| 45 M (premissa para o L1) | 187 | 1,35 milhão |

Com envio diário, **1 milhão de medidores** precisariam de ~240 bilhões de gás por dia, cerca de **74% de toda a capacidade diária** de um L1 com blocos de 45 M. É mais um motivo, além do custo, para que medição em escala de distribuidora não grave cada leitura individualmente numa rede pública. As saídas usuais são:
- uma rede permissionada ou L2 dedicada;
- agregar as leituras de vários medidores numa transação, gravando um hash e mantendo os dados num indexador;
- intervalos maiores.

O protótipo usa uma rede permissionada (Anvil controlado pelo operador), e isso está declarado como limitação no `CLAUDE.md` e no `docs/contrato-inteligente.md` §9.

## 11. Discussão

- **A arquitetura cobra por medidor, não por kWh.** É uma característica do desenho (uma transação por período), não do contrato em si. Isso ajuda a justificar a escolha da rede no TCC: o modelo de custo só fecha numa rede de taxa muito baixa ou operada pela própria distribuidora.
- **O maior custo operacional fora da cadeia é a consulta da trava de violação**, não a leitura. Há duas melhorias simples, nenhuma implementada:
  - aumentar `intervaloSincronizacaoConfigMs` (5 min → 1 h reduz as requisições de 8.640 para 720);
  - reaproveitar a sessão TLS ou a conexão.
  O custo é demorar mais para o medidor saber que a distribuidora regularizou uma violação.
- **A otimização de gás não mudaria a conclusão.** Guardar a leitura só como hash e eventos, sem os 9 slots, cortaria a maior parte dos ~240 mil de gás. Mas exigiria um indexador para auditar os valores e iria contra a diretriz de legibilidade do contrato. Mesmo cortando 80% do gás das leituras, o L1 a 2 gwei ainda custaria ~R$ 46,88/mês por medidor (R$ 34,88 das leituras, mais cobrança e pagamento).
- **Cancelar uma cobrança é barato** (70 mil de gás). O que custa é refazer a cobrança (~404 mil), equivalente a ~1,7 leituras.

## 12. Limitações deste estudo

- **Consumo simulado.** Os perfis são ilustrativos. O medidor físico tem só calibração de bancada (2026-10-27) e não mediu essas famílias.
- **Gás medido no Anvil.** Os valores dependem do compilador e das regras de gás da EVM do Foundry `v1.8.5`. L2s com outra medição de gás ou outra taxa de dados terão valores diferentes.
- **Preço do gás e cotação são premissas,** não observações do dia. Os cenários cobrem a faixa plausível, não a prevêem.
- **Handshake mTLS parcialmente estimado:** a parte do servidor foi medida com `openssl` (TLS 1.3, com troca de chaves híbrida no lado do cliente), não com o ESP32. O tamanho real depende da versão de TLS e das cifras do mbedTLS.
- **Sem medição de energia, latência ou bateria do ESP32.** As contagens de comunicação vêm do código.
- **A fatura do protótipo não é a fatura regulada:** sem custo de disponibilidade, tributos e bandeiras.
- **Mês de 30 dias.** Meses de 31 dias têm uma leitura a mais (+240.236 gás).

## Referências

- Código: `firmware/esp32/src/config.h`, `firmware/esp32/src/transporte.cpp`, `services/oracle/src/servidor.ts`, `services/oracle/src/blockchain.ts`, `contracts/src/RegistroEnergia.sol`.
- Protocolo e cadência: [`protocol/esp32-oracle.md`](protocol/esp32-oracle.md); contrato: [`contrato-inteligente.md`](contrato-inteligente.md).
- Dados da simulação: [`estudo-familias/resultado.json`](estudo-familias/resultado.json), gerados por [`estudo-familias/simular-mes.cjs`](estudo-familias/simular-mes.cjs).
- Consumo residencial médio (~160 kWh/mês, atribuído à EPE 2023, fonte secundária): [anais Even3](https://static.even3.com/anais/1298453.pdf). Para o valor oficial, consultar o Anuário Estatístico de Energia Elétrica da EPE. Contexto de 2025: [Cenário Energia](https://cenarioenergia.com.br/2025/06/18/consumo-de-energia-eletrica-cresce-21-no-1o-trimestre-de-2025-puxado-por-residencias-e-industria/).
- Preço do gás no Ethereum (fontes secundárias, usadas só para escolher os cenários): [SQ Magazine, estatísticas de taxas](https://sqmagazine.co.uk/ethereum-gas-fees-statistics.md); [Dextools, guia de gas price 2026](https://www.dextools.io/news/what-is-gas-price-gwei-ethereum-fees-guide-2026). Para uma série confiável: Etherscan Gas Tracker ou o painel "eth-gas-prices" no Dune.
