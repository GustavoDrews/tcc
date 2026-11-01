# Leitura consolidada periódica por medidor

> Incorporada na `v0.16.0` (PR #1, merge em `main` em 2026-10-17).
>
> **Nota (`v0.28.0`):** os nomes de contrato, funções, campos, arquivos, scripts, variáveis e logs citados aqui são os da época, em inglês (`EnergyRegistry`, `recordReading`, `vps-up.sh --fresh`...). Desde a `v0.28.0` estão em pt-BR (`RegistroEnergia`, `registrarLeitura`, `vps-subir.sh --do-zero`...); a correspondência completa está na [ADR 0012](adr/0012-identificadores-em-portugues.md). A migração da `v0.28.0` está em [`implantacao-e-migracao.md`](implantacao-e-migracao.md).
>
> **Nota (`v0.24.0`):** este documento registra a `v0.16.0` e foi mantido como histórico. Referências a firmware autorizado, firmware revogado, intervalo configurável e OTA descrevem aquele estado: a atualização remota de firmware foi removida na `v0.24.0` (a versão do firmware é só informativa e o intervalo de envio é fixo no firmware, 24 h). O roteiro de migração da §7 continua válido para qualquer mudança de interface do contrato.
>
> **Situação da VPS:** o deploy automático do merge reconstruiu Oracle, Client e Distributor com o ABI novo, mas `vps-decide.sh` manteve o contrato da `v0.15.0` (decisão "skip"): `getMeter` devolvia 320 bytes e o ABI novo esperava 352, e Client, Distributor e o Oracle falharam até a migração.
>
> **Migração executada em 2026-10-17** com `./docker/scripts/vps-up.sh --fresh`, autorizada pelo dono do projeto (o histórico de testes da VPS — faturas pagas e faturas criadas manualmente — foi descartado). Deploy + Seed recriaram o cenário de demonstração no mesmo endereço `0x934355951De44913941732BE0fA27a29edc9f749` (mesmo deployer, nonce 0 numa chain nova). Verificado pelo RPC público: `getMeter` com 352 bytes decodificado pelo ABI novo, 3 medidores com 3/2/2 leituras, 3 faturas, 7 eventos `EnergySummaryRecorded`, carteira do Oracle autorizada e bundles do Client/Distributor com o endereço e o ABI novos. O ESP32-001 não estava cadastrado na VPS, então não houve reprovisionamento.
>
> **Nova reimplantação em 2026-10-21** (`vps-up.sh --fresh`, autorizada) para levar B1 e B4 à VPS; o ESP32-001 foi provisionado como medidor 4. Detalhes em `docs/seguranca.md` §4.
>
> **Migração para a `v0.23.0` em 2026-10-22** (`vps-up.sh --fresh`, autorizada; backup da chain anterior na VPS) por causa da mudança de interface das correções SC-1 a SC-4. O ESP32-001 ainda não foi recadastrado. Detalhes em `docs/seguranca.md` §4.

## 1. Objetivo e resultado

Na `v0.15.0` o ESP32 enviava uma leitura assinada a cada 10 s e o Oracle gravava **uma transação por leitura**: cerca de 8.640 transações por medidor por dia. Agora são três frequências independentes:

| Frequência | Onde | Padrão |
|---|---|---|
| Aquisição e cálculo de energia | ESP32, `measurementIntervalMs` | 10 s |
| Comunicação com o Oracle | ESP32, `REPORT_INTERVAL_MS` | 24 h (configurável; ex.: 30 s em demonstração) |
| Escrita na blockchain | Oracle, uma `recordReading` por relatório aceito | 1 por medidor por período |

Exceção: uma violação de tamper é comunicada na hora, como **uma** leitura extra (uma transação a mais).

Não há banco de dados, fila persistente, agregação no Oracle nem transação em lote para a frota. "Uma transação por medidor por dia" é diferente de "uma transação por dia para todos os medidores": cada medidor continua com sua própria `recordReading`, assinatura e sequência; o lote para a frota não foi necessário e não foi implementado.

## 2. Fluxo antes da mudança (confirmado no código da `v0.15.0`)

1. `main.cpp::loop()` disparava a cada `measurementIntervalMs = 10000` e, **no mesmo tick**, medição e envio.
2. `sequence_store.cpp::reserveNext()` gravava a próxima sequência na NVS (namespace `energy`) antes do uso.
3. Modo `SIMULATION`: `createSimulatedMeasurement()` devolvia valores fixos com `energyWh = 1`. Modo `REAL`: `EnergyAccumulator` somava energia **só em RAM** (`sensors.cpp`), zerando a cada boot — e está bloqueado por `calibrationValid = false`.
4. `protocol.cpp::canonicalReading()` → SHA-256 → Ed25519 (`signReading`) → `buildPayload()` → `transport.cpp::postReading()` por mTLS.
5. Oracle: `server.ts` (mTLS, SAN `urn:tcc:device:<id>`, lock por dispositivo) → `validation.ts` → `authentication.ts::verifyDeviceSignature()` → `blockchain.ts::recordReading()`, que esperava o recibo **sem timeout** e tratava toda sequência repetida como erro `409`.
6. Contrato `recordReading`: Oracle autorizado, medidor ativo, firmware autorizado, sequência e timestamp crescentes, `powerFactor ≤ 1000`, latch de tamper e `dataHash`. **Não verificava** se `energyWh` diminuía — isso só era barrado em `createBill`.
7. Faturamento: `createBill(meterId, startIndex, endIndex, dueDate)` cobra `readings[end].energyWh − readings[start].energyWh`.

Problemas latentes encontrados durante a análise e corrigidos aqui:

- `TamperSimulator` fica em RAM. Depois de um reboot posterior a um tamper confirmado, o firmware voltaria a enviar `tamperDetected=false`, que o contrato rejeita para sempre: o medidor ficaria travado.
- A simulação enviava `activePowerMw = 220000000` (220 kW) para 220 V × 1 A; o correto é `220000` mW (220 W).
- O teste de integração do Distributor enviava transações para `127.0.0.1:8545` fixo, ignorando `VITE_ANVIL_RPC_URL`.

## 3. Arquitetura

### 3.1 Firmware

`src/report_scheduler.{h,cpp}` concentra a decisão de **quando** enviar (sem dependência de Arduino, para ser testável nativamente); `main.cpp` só mede e implementa `ReadingSender` (reserva sequência, assina, envia por mTLS).

- **Contador cumulativo.** `EnergyAccumulator` (double, precisão sub-Wh) soma `P·Δt` a cada medição; potência ≤ 0 é ignorada, então o contador nunca diminui. O valor enviado é `floor(Wh)` — função monotônica, sem decréscimo por arredondamento; a fração continua acumulando.
- **Persistência.** A cada `ENERGY_CHECKPOINT_INTERVAL_MS` (5 min) o contador é gravado na NVS em mili-Wh inteiros (`energyMilliWh`, `putULong64`, mesmo padrão da sequência). **Antes de cada envio** ele é gravado de novo; assim um reboot nunca deixa o contador local abaixo de um valor já enviado (do contrário toda leitura seguinte seria rejeitada por `EnergyCounterDecreased`). No boot, `EnergyAccumulator::seed()` retoma do valor salvo. Perda máxima num reset inesperado: a energia de um intervalo de checkpoint (≈ 18 Wh a 220 W), nunca um decréscimo.
- **Período.** Rolante, em tempo de parede NTP: vence quando `agora − lastReportAt ≥ REPORT_INTERVAL_MS`. `lastReportAt` (NVS) só avança quando um relatório **agendado** é confirmado; um reboot não reinicia a contagem. Não há corte de calendário nem fuso. Relógio que volta no tempo não dispara relatório.
- **Tamper.** Na primeira detecção local, `tamperPending=true` é gravado **antes** de qualquer rede; o relatório imediato tem prioridade sobre o agendado e não altera a cadência. Só uma resposta 2xx limpa a pendência (grava `tamperConfirm=true` antes de `tamperPending=false`). Depois de confirmado, toda leitura sai com `tamperDetected=true`; novas transições locais não geram outra leitura extra (o contrato só registra `TamperDetected` uma vez).
- **Respostas.** 2xx confirmado; 502/504/erro de rede/timeout/resposta ilegível → reenvia **o mesmo payload** (mesma sequência) a cada 10 s; 409/422 → descarta o payload e, após 5 min, monta outro com nova sequência e dados atuais. Um 409 nunca é sucesso.
- **Modo REAL** continua bloqueado enquanto `calibrationValid = false`.

Custo de escrita na flash (5 min): 288 gravações/dia. Pela estimativa da Espressif (NVS ≈ 1 apagamento de página a cada 126 gravações), 288 × 365 × 10 / 126 ≈ **8.342 apagamentos em 10 anos**, abaixo do limite conservador de 10 mil e do típico de 100 mil ciclos por setor. O teste `test_checkpoint_cadence_fits_the_flash_erase_budget` refaz essa conta a partir das escritas contadas pelo próprio agendador.

### 3.2 Oracle

`blockchain.ts::recordReading()` agora é idempotente:

1. Relê `getMeter` on-chain (nunca cache).
2. `sequence < lastSequence` → `409`. `sequence == lastSequence` → busca `getLatestReading` e recalcula o `dataHash`: igual → `200 already-recorded` (sem transação); diferente → `409 sequence conflict`.
3. Pré-checa timestamp e `energyWh >= lastEnergyWh` (`409`).
4. Se a mesma leitura ainda está pendente no mempool (mapa em memória por processo), espera **a mesma** transação em vez de transmitir outra; se o nó não a conhece mais, transmite de novo.
5. `simulateContract` → `writeContract` → `waitForTransactionReceipt({ timeout: ORACLE_TRANSACTION_TIMEOUT_MS })`. Timeout → `504` (a transação é mantida). Revert na simulação → `422` com o nome do erro. Recibo revertido → relê o estado: se a leitura idêntica já foi confirmada por outra submissão, `200`; senão `502`.

Depois de um restart do Oracle o mapa em memória está vazio e isso não afeta a correção: o passo 2 depende só do estado on-chain.

O recibo é consultado a cada 1 s. A partir do Anvil 1.8 o bloco é minerado logo depois de `eth_sendRawTransaction` retornar, então a primeira consulta costuma vir vazia; com o intervalo padrão do viem (4 s) cada leitura levaria ~4 s, perto do timeout HTTP de 5 s do ESP32.

### 3.3 Contrato

Mudanças pequenas e compatíveis em `EnergyRegistry.sol`:

- `Meter.lastEnergyWh` (último contador confirmado; `0` para medidor novo). Dado persistente necessário para a regra; não duplica o histórico.
- `recordReading` rejeita `energyWh < lastEnergyWh` (`EnergyCounterDecreased`). Igual é aceito (período sem consumo).
- Evento `EnergySummaryRecorded(meterId, sequence, previousEnergyWh, energyWh, consumptionWh, tamperDetected)` em toda leitura aceita. É dado de consulta para indexadores e testes (eventos são muito mais baratos que storage); `consumptionWh` é calculado on-chain a partir do estado, nunca informado pelo dispositivo. Não se chama "diário" porque leituras de tamper também o emitem.
- `ReadingRecorded`, `TamperDetected`, `Reading`, `Bill`, `createBill`, `payBill` e `computeDataHash` não mudaram. O array `readings` passa a guardar um snapshot por período; o faturamento por índices continua igual.

Client e Distributor não precisaram de mudança de código: leem as structs por nome, e o campo novo fica ao final de `Meter`. `packages/types` e `packages/abi` foram atualizados.

## 4. Pesquisa externa (consultada em 2026-10-17)

| Fonte | Conclusão útil | Limite para este projeto |
|---|---|---|
| [DLMS UA — Core specifications](https://www.dlms.com/core-specifications/) | Padrão de medição inteligente (IEC 62056): modelo de objetos COSEM, códigos OBIS, camada de aplicação e perfis de comunicação, independente do transporte. | A página pública não detalha cadência nem codificação (Blue/Green Book). **Este projeto não implementa DLMS/COSEM**: usa protocolo próprio HTTPS/mTLS com JSON e texto canônico assinado. A comparação é só conceitual. |
| [GOV.UK — Smart meters: how they work](https://www.gov.uk/guidance/smart-meters-how-they-work) | Medidores registram consumo em intervalos de meia hora, comunicam por rede dedicada e o cliente paga pelo uso real. | Não informa a frequência de envio ao fornecedor nem como os dados são consolidados para faturar. |
| [Ofgem — P272/P322 half-hourly reads](https://www.ofgem.gov.uk/guidance/moving-half-hourly-energy-reads-bsc-p272-and-p322-guide-businesses) | Liquidação a cada 30 min para certas classes de consumidores; o guia reconhece que coletar e processar com mais granularidade exige mais tempo e recursos. | Não quantifica granularidade × volume nem descreve a consolidação na fatura. Serve como evidência de que o setor trata a granularidade como compromisso de custo. |
| [ethereum.org — Data storage strategies](https://ethereum.org/developers/docs/data-availability/blockchain-data-storage-strategies/) | Slot novo de storage ≈ 22.100 gas; evento ≈ 375 + 8 gas/byte. Dados lidos só fora da cadeia saem mais baratos como evento. | Não trata medição de energia; a conclusão "escrever menos em storage" é inferência da tabela de custos. |
| [ethereum.org — Transactions](https://ethereum.org/developers/docs/transactions) | Toda transação paga taxa (gas × preço) debitada do remetente; cada transação paga sua própria parte fixa (21.000 gas). | "Menos transações ⇒ menos taxa" é inferência do modelo de gas, não recomendação literal. |
| [Espressif — File System Considerations](https://docs.espressif.com/projects/esp-idf/en/v6.0/esp32/api-guides/file-system-considerations.html) | NVS é para dados que mudam pouco; não serve para log ou escrita frequente; NOR flash suporta tipicamente 100.000+ apagamentos por setor; recomenda partições NVS separadas para grupos com taxas de atualização muito diferentes. | Não dá limite de escritas/min para NVS. |
| [Espressif — NVS FAQ](https://docs.espressif.com/projects/esp-faq/en/latest/software-framework/storage/nvs.html) | Organização em páginas reduz apagamentos/escritas por um fator de ~126; exemplo oficial de 4 bytes/min por 10 anos ≈ 42 mil apagamentos. | Ordem de grandeza, não garantia; a vida útil varia com o chip de flash. |

**Custo neste TCC.** A VPS roda Anvil, ambiente EVM de demonstração sem taxas financeiras reais. O valor monetário futuro depende da rede de produção escolhida (L1, L2, rede permissionada) e do preço do gas na época. O que se mede aqui é gas: `recordReading` custou **191.577 de gas de execução** numa leitura subsequente e 289.177 na primeira leitura de um medidor (`forge test --match-test test_RecordReadingEmitsEnergySummaryWithPreviousAndCurrent -vvvv`), mais 21.000 fixos da transação e o calldata. Cada leitura também acrescenta ~9 slots de storage ao histórico. Com envio a cada 10 s eram ~8.640 desses por medidor por dia; agora, 1 (+1 se houver tamper). Para estimar: `custo ≈ gas por leitura × preço do gas × preço do token × leituras por dia`.

## 5. Testes

| Suíte | Comando | O que comprova |
|---|---|---|
| Contrato | `cd contracts && forge test -vvv` | Contador crescente, igual aceito, decrescente rejeitado; anterior/atual/consumo no evento; sequência/timestamp; hash incorreto; Oracle não autorizado; firmware revogado (`test_FirmwareLifecycleAndQueries`); tamper irreversível; snapshots diários + leitura extra de tamper + conservação + fatura; intervalo duplicado; pagamento. |
| Firmware | `cd firmware/esp32 && pio test -e native` | `test_scheduler`: 30 dias simulados com o `ReportScheduler` real — **259.200 medições, 30 envios agendados, 1 envio imediato de tamper** (duas transições locais, a segunda absorvida pelo latch), 3 timeouts reenviando a mesma sequência, contador e sequência crescentes, soma dos deltas = diferença total, 8.640 checkpoints. Também: intervalo configurável, nada antes do prazo, reboot antes do checkpoint sem regressão, tamper pendente sobrevivendo a reboots e a respostas 504/-1003/409, orçamento de apagamentos da flash. |
| Oracle (unitário) | `cd services/oracle && npm test` | `reconciliation.test.ts` com client viem falso: timeout → 504, retry com transação pendente sem nova transmissão, transação descartada pelo nó, reenvio idêntico → 200, conflito/atraso → 409, revert → 422, falha de RPC → 502. |
| Oracle (integração) | `anvil --port 18545 &` e `ORACLE_RPC_URL=http://127.0.0.1:18545 npm run test:integration` | Contrato real compilado + HTTPS/mTLS real: 5 resumos diários com exatamente 1 transação cada (nonce do Oracle) e conservação de energia nos eventos; reenvio idêntico aceito com 200 por uma **nova instância** do Oracle; reenvio antigo/conflitante → 409; contador decrescente → 409 sem transação; **timeout real** (automine desligado) → 504 duas vezes com uma única transação no mempool, depois 200; tamper imediato no meio do período e latch mantido; firmware revogado → 422; fatura a partir de dois snapshots. |
| Client / Distributor (integração) | Deploy + Seed num Anvil próprio e `npm run test:integration` | Leitura do cenário de seed, pagamento e criação de fatura contra o contrato real. |

Testes de integração nunca aparecem como "skipped": `npm test` não os carrega e `npm run test:integration` falha (código ≠ 0) se o nó não estiver acessível. No CI (`.github/workflows/ci.yml`) eles rodam nos jobs `services`, `frontend-integration` e `firmware`, sem `continue-on-error`; falha deixa o CI vermelho. Tornar esses jobs obrigatórios para merge é configuração de proteção de branch no GitHub, fora do repositório.

Use sempre um Anvil efêmero em outra porta: a suíte do Oracle avança o relógio e desliga o automine, e a do Distributor cria uma fatura.

Deploy + Seed para os frontends (reaproveita o script da stack):

```sh
anvil --port 18546 --silent &
cd contracts && RPC_URL=http://127.0.0.1:18546 OUTPUT_FILE=/tmp/registry.env sh ../docker/scripts/deploy-seed.sh
cd ../apps/client
VITE_ANVIL_RPC_URL=http://127.0.0.1:18546 VITE_ENERGY_REGISTRY_ADDRESS=$(sed -n 's/^ENERGY_REGISTRY_ADDRESS=//p' /tmp/registry.env) npm run test:integration
```

### Verificação manual em hardware (não coberta pelo CI)

O round-trip real da NVS (`Preferences`) não compila no ambiente nativo, como já acontecia com a sequência. Roteiro:

1. Gravar com `PLATFORMIO_BUILD_FLAGS="-D REPORT_INTERVAL_MS=60000"`; anotar `[ENERGY] Restored counter` e o `energyWh` do primeiro `[REPORT]`.
2. Esperar mais de 5 min (um checkpoint) e reiniciar pela tecla EN. O contador restaurado deve ser ≥ o último `energyWh` enviado, e a `sequence` seguinte maior que a anterior.
3. Enviar `t` no Serial; deve sair um `[REPORT] ... tamperDetected=true` imediato. Desligar o Oracle antes e confirmar `[TAMPER] Pending notification: yes` depois de um reboot; religar o Oracle e confirmar o envio.
4. Enviar `t` de novo (simulador volta a normal): os relatórios seguintes continuam com `tamperDetected=true`.

## 6. Como validar a redução de transações

- Automático: `test_thirty_days_count_measurements_reports_and_tamper_separately` (firmware) conta medições × envios; o teste de integração do Oracle compara o nonce da carteira do Oracle antes/depois (uma transação por período, nenhuma em reenvio).
- Manual na stack local com `REPORT_INTERVAL_MS` curto: `cast logs --rpc-url http://127.0.0.1:8545 --address $ENERGY_REGISTRY_ADDRESS 'EnergySummaryRecorded(uint256,uint256,uint256,uint256,uint256,bool)'` deve mostrar um evento por período por medidor (+1 por tamper); `cast call $ENERGY_REGISTRY_ADDRESS 'getReadingCount(uint256)(uint256)' 1` cresce na mesma proporção.

## 7. Migração (deliberada, só com autorização explícita)

Nada desta seção foi executado. Contratos não são atualizáveis no mesmo endereço: o `EnergyRegistry` novo terá **outro endereço**.

Por que não basta fazer merge em `main`: `docker/scripts/vps-decide.sh` mantém o contrato existente sempre que há bytecode no endereço salvo e `owner()` confere; ele não compara bytecode. O merge reconstrói Oracle e frontends com o ABI novo apontando para o contrato antigo, e a decodificação de `Meter` falha — foi o que aconteceu no deploy do merge de 2026-10-17 (ver o aviso no topo). Em mudanças futuras de interface, a migração e o merge precisam ser um único passo planejado. Para a `v0.16.0` a VPS já foi migrada (ver o aviso no topo); os passos ficam como roteiro para a próxima mudança de interface.

1. Confirmar CI verde no branch (contratos, firmware, Oracle, integração).
2. Decidir o que fazer com o histórico de demonstração atual. Ele **não** migra para o contrato novo; o Seed recria o cenário de demonstração.
3. Na VPS, com autorização: `./docker/scripts/vps-up.sh --fresh` (pede para digitar `apagar`). Ele implanta o contrato novo, roda o Seed, grava o novo `ENERGY_REGISTRY_ADDRESS` em `.docker/vps.env` e reconstrói Oracle e frontends com esse endereço.
4. Registrar o novo endereço e conferir que Oracle (`ENERGY_REGISTRY_ADDRESS`) e frontends (`VITE_ENERGY_REGISTRY_ADDRESS`) usam o mesmo. `packages/abi/EnergyRegistry.json` já vai versionado no commit.
5. Regravar o ESP32 com o firmware novo e escolher uma das opções (a chave pública Ed25519 é provisionada por contrato, então o contrato novo não a conhece):
   - **Apagar a NVS** e refazer o enrollment completo (token, prova, CSR, certificado). Sequência, contador e estado de tamper recomeçam do zero, coerentes com o contrato novo. É o "reset de desenvolvimento" já documentado.
   - **Manter a NVS**: o firmware se considera provisionado e não refaz o enrollment. A carteira do Oracle chama `provisionDevice(meterId, publicKey)` no contrato novo com a chave impressa no boot (`[IDENTITY] Public key: 0x…`); o certificado mTLS continua válido. O primeiro relatório trará o contador acumulado do dispositivo (salto grande e válido). Atenção: se o dispositivo já tiver `tamperConfirm=true`, ele continuará enviando `tamperDetected=true` no contrato novo.
6. Só então fazer merge em `main`; o `deploy-vps.yml` encontrará o contrato novo e seguirá com "skip".

Localmente, `./docker/scripts/up.sh` já recria Anvil, contrato e seed a cada execução.

## 8. Limitações

- O contador da ESP32 pode perder até um intervalo de checkpoint em reset inesperado (subcontagem pequena, nunca regressão). Medidores reais usam registrador não volátil dedicado.
- O mapa de transações pendentes do Oracle é por processo; vários Oracles em paralelo para o mesmo medidor não são suportados (como antes).
- Sem confirmação do Oracle (rede fora por muito tempo), o relatório do período atrasa; nenhum dado se perde porque o contador é cumulativo.
- `REAL` continua bloqueado até a calibração ser validada; o tamper continua simulado.
- A Espressif recomenda partições NVS separadas para dados com taxas de atualização diferentes; o projeto ainda usa a partição `nvs` padrão (compartilhada com Wi-Fi). Com 288 gravações/dia o orçamento de apagamentos tem folga, mas uma partição dedicada é melhoria futura.
