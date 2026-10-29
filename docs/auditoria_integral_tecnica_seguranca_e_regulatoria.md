# Auditoria integral do TCC: arquitetura, segurança, smart contract, OTA, aplicabilidade e conformidade regulatória brasileira

> **Nota (2026-10-29).** Secure Boot e Flash Encryption foram retirados do escopo do TCC (orientador) e removidos do repositório; as menções abaixo são histórico e ficam como trabalho futuro.

> **Nota (`v0.24.0`, 2026-10-28).** Documento histórico. A auditoria analisou a `v0.20.0` (com OTA); a atualização remota de firmware foi removida na `v0.24.0` por orientação do orientador. As referências a OTA, firmware autorizado, código em execução, rollback, `securityVersion` e a `docs/ota-remoto.md` (removido; está no histórico do Git) descrevem o sistema auditado, não o estado atual. Os achados que não dependem do OTA continuam aplicáveis.

| | |
|---|---|
| **Projeto** | Protótipo de medição e faturamento de energia residencial com ESP32, Oracle e `EnergyRegistry` (monorepo `tcc`) |
| **Data da análise** | 2026-10-22 |
| **Atualização** | 2026-10-23, sobre a `main` em `1a4c6c4` (após a `v0.23.0` e os PRs #21–#24): situação de cada achado na [§1.1](#11-situação-dos-achados-em-2026-10-23). O texto das demais seções é o da análise original; onde um achado mudou, há uma nota **Situação (2026-10-23)** |
| **Estado analisado** | branch `feat/filtros-exportacao`, commit `cdcff96`, árvore limpa; contrato e protocolo da `v0.20.0` |
| **Método** | Leitura do código, testes, configurações e documentos; execução local de `forge test --gas-report`; reprodução de três cenários de lógica em um Anvil efêmero (porta 18777, descartado ao fim); pesquisa regulatória em fontes públicas consultadas em 2026-10-22 |
| **Escopo excluído** | Nenhuma alteração de código, configuração, VPS ou chain persistente. Nenhum teste em hardware foi refeito: resultados de bancada citados vêm de `docs/ota-remoto.md` §9 e estão identificados como tal |
| **Natureza** | Análise técnica e informativa. **Não substitui parecer jurídico nem avaliação formal de engenharia, metrologia ou segurança elétrica** |

## 1.1 Situação dos achados em 2026-10-23

Conferida no código da `main` (`1a4c6c4`), na suíte Foundry (77 testes: 68 em `EnergyRegistry.t.sol` e 9 em `DemoScenario.t.sol`, todos passando) e, para a VPS, por leitura via SSH e RPC público em 2026-10-23. Nenhum teste em hardware foi refeito.

| ID | Situação | Evidência |
|---|---|---|
| SC-1 | **Corrigido** e implantado na VPS (`v0.23.0`) | `dc400a2`: `approve*/reject*` e `acceptMeterCustomerChange` recebem o valor visto e revertem com `ProposalChanged` se a proposta mudou |
| SC-2 | **Mitigado** (limitação estrutural continua) | `71e0f61`: trocar um cliente já associado exige `proposeMeterCustomer` + 7 dias de aviso público (`CUSTOMER_CHANGE_NOTICE`) ou anuência do cliente atual. O owner ainda pode trocar o titular sem veto do cliente, mas não no mesmo bloco nem sem aviso público |
| SC-3 | **Mitigado** | `0d08d35`: a substituta de uma versão ativa revogada é obrigatória (o cliente não recusa; qualquer conta aplica após 7 dias). As leituras continuam rejeitadas durante o aviso (até 7 dias, salvo aprovação antecipada); o contador cumulativo preserva a energia |
| SC-4 | **Corrigido** e implantado na VPS (`v0.23.0`) | `1225122`: `customerSinceReadingIndex` + `ReadingsBeforeCustomerPeriod` |
| SC-5 | **Parcial** (não implantado na VPS: muda a ABI) | `cancelBill(billId, reason)`: o owner cancela cobrança **não paga**, o registro fica, o intervalo é liberado e `BillCancelled` registra o motivo. Cobrança paga continua sem correção, estorno ou contestação |
| SC-6 / OR-1 | Aberto | `recordReading` e `ReadingRecorded` continuam sem a assinatura Ed25519 |
| SC-7 | Aberto | `billedReadingPeriods` continua no contrato |
| SC-8, SC-9 | Limitações (sem mudança) | `owner` imutável; "segurança" = `securityVersion` escolhida pelo owner |
| OTA-1 | Aberto (roadmap) | Binário OTA sem assinatura do publicador |
| OTA-2 | Aberto | `confirmRunningFirmware` apaga a tentativa sem comparar a versão embutida com o alvo; um binário com versão embutida errada ainda é reinstalado. O B7 (`docs/seguranca.md`) só cobre falha de download/gravação e hash divergente |
| FW-1 | Não reavaliado | `identity.begin()` continua no `setup()` antes do Wi-Fi |
| FW-2, FW-3 | Abertos | Dependem dos ensaios de calibração (§10.3) |
| FW-4 | Aberto | `ArduinoJson@^7.4.2`, `Crypto@^0.4.0` com faixa de versão |
| OR-2 | Aberto (sem teste) | Não há teste de concorrência de nonce entre medidores |
| OR-3 | Aberto | `/device-config` não verifica `meter.active` (só `recordReading` verifica) |
| INF-1 | Aberto | Oracle, OTA e Anvil continuam na mesma rede Docker `tcc`; owner = conta do nó |
| INF-2 | Aberto | `--state-interval 30`; backup só manual (antes da migração de 2026-10-22) |
| INF-3 | Limitação (sem mudança) | Anvil controlado pelo operador |
| INF-4 | **Mitigado** | `f00e3a2` (#24): `cloudflared` saiu do caminho padrão (profile `tunnel`); a imagem segue em `latest` quando ativada |
| APP-1 | Aberto | dApps consultam eventos com `fromBlock: 0n` |
| DOC-1 | **Corrigido** nesta atualização | `docs/ota-remoto.md` §7 e `README.md` passam a apontar para a migração registrada em `docs/seguranca.md` §4 |
| DOC-2 | **Corrigido** nesta atualização | Ressalva de SC-2 adicionada em `docs/seguranca.md` §1 e `docs/ota-remoto.md` §2.1 |
| DOC-3 | Sem mudança | Diretório local ignorado pelo Git |

**Mudanças de infraestrutura depois da análise** (afetam a §12):
- 2026-10-22 (#22): Client, Distributor e RPC saem pelo Caddy (DNS-only, Let's Encrypt), com HSTS, CSP, `X-Frame-Options` e `Permissions-Policy`. O RPC Gateway ganhou limite por IP (1200 chamadas/min).
- 2026-10-23 (#24): o túnel Cloudflare foi apagado no dashboard e o `cloudflared` derrubava todo deploy (`up --wait`). Passou a ser opcional (profile `tunnel`). O CI passou a rodar `docker/scripts/test-vps-decide.sh`.
- Estado da VPS em 2026-10-23: código em `1a4c6c4`, contrato `0x9343…f749` com o bytecode atual (17.186 bytes), `Deploy VPS` verde. Só os medidores 1 a 3 do Seed existem (`nextMeterId = 4`): **o ESP32-001 ainda não foi recadastrado nem refez o enrollment** depois da migração de 2026-10-22, então hoje nenhum dispositivo real envia leituras à VPS.

**Recomendações (§17):** R3 e R5 concluídas; R4 concluída pela opção (a); R6 parcial (ressalvas desta atualização; a monografia continua pendente); R1, R2, R7, R8 e R9–R18 abertas. R16 avançou só no `cloudflared` (fora do caminho padrão).

---

## Sumário

1. [Capa, data e escopo](#auditoria-integral-do-tcc-arquitetura-segurança-smart-contract-ota-aplicabilidade-e-conformidade-regulatória-brasileira) · [1.1 Situação em 2026-10-23](#11-situação-dos-achados-em-2026-10-23)
2. [Resumo executivo](#2-resumo-executivo)
3. [Conclusões principais](#3-conclusões-principais)
4. [O que o projeto pretende resolver](#4-o-que-o-projeto-pretende-resolver)
5. [Arquitetura atual comprovada](#5-arquitetura-atual-comprovada)
6. [Inventário dos componentes e status de implementação](#6-inventário-dos-componentes-e-status-de-implementação)
7. [Auditoria do fluxo OTA e do firmware](#7-auditoria-do-fluxo-ota-e-do-firmware)
8. [Auditoria do smart contract](#8-auditoria-do-smart-contract)
9. [Segurança do ESP32 e do Oracle](#9-segurança-do-esp32-e-do-oracle)
10. [Medição física, precisão e validação experimental](#10-medição-física-precisão-e-validação-experimental)
11. [Consumo de GAS e sustentabilidade](#11-consumo-de-gas-e-sustentabilidade)
12. [Infraestrutura e operação](#12-infraestrutura-e-operação)
13. [Aplicabilidade e limites do projeto](#13-aplicabilidade-e-limites-do-projeto)
14. [Análise jurídica e regulatória brasileira](#14-análise-jurídica-e-regulatória-brasileira)
15. [Pontos fortes que merecem destaque](#15-pontos-fortes-que-merecem-destaque)
16. [Falhas e riscos encontrados](#16-falhas-e-riscos-encontrados)
17. [Matriz priorizada de recomendações](#17-matriz-priorizada-de-recomendações)
18. [Plano de evolução em fases](#18-plano-de-evolução-em-fases)
19. [Experimentos e testes ainda necessários](#19-experimentos-e-testes-ainda-necessários)
20. [Conclusão sobre a maturidade](#20-conclusão-sobre-a-maturidade)
21. [Referências](#21-referências)

### Legenda de classificação dos achados

| Categoria | Significado |
|---|---|
| **Confirmado** | O código ou a evidência demonstra diretamente o problema |
| **Provável** | Indícios fortes; falta reproduzir ou validar o impacto |
| **Potencial** | Risco plausível que depende de condições específicas |
| **Limitação conhecida** | O sistema não promete impedir o cenário; precisa ser delimitado |
| **Melhoria recomendada** | O comportamento é válido, mas pode ser aperfeiçoado |
| **Trabalho futuro** | Não precisa fazer parte da implementação atual |

---

## 2. Resumo executivo

O projeto implementa, de ponta a ponta e com testes automatizados, uma cadeia **dispositivo → Oracle → contrato → dApps** em que cada leitura consolidada é assinada por uma chave Ed25519 gerada no ESP32, transportada por mTLS com certificado P-256 próprio, validada pelo Oracle contra a identidade registrada on-chain e gravada no `EnergyRegistry`, que impõe de forma independente monotonicidade de `sequence`, `timestamp` e contador de energia, firmware autorizado, latch de tamper e as regras de faturamento. O fluxo OTA liga o SHA-256 do binário ao valor registrado on-chain, tem rollback do bootloader e piso de `securityVersion`, e já foi exercitado em bancada (10 cenários documentados). A suíte Foundry tem 67 testes, todos passando nesta análise (77 em 2026-10-23).

O que o projeto **não** demonstra ainda é o elo físico: o modo `REAL` está bloqueado porque não houve calibração, então nenhuma leitura registrada até hoje representa energia medida por sensores. Toda a evidência de ponta a ponta usa o modo `SIMULATION` (220 V, 1 A, 220 W fixos). Isso é declarado com honestidade nos documentos do repositório e precisa continuar assim na monografia.

> **Situação (2026-10-23):** os itens 1 e 4 abaixo foram corrigidos, e os itens 2 e 3 foram mitigados (§1.1).

Esta auditoria encontrou **quatro problemas de lógica confirmados** no contrato, nenhum deles com perda de fundos, mas todos relevantes para o que o TCC afirma sobre consentimento e faturamento:

1. **A aprovação do cliente não fixa a versão aprovada** (`approveMeterFirmware(meterId)` aplica a proposta *vigente no momento da execução*): reproduzido no Anvil efêmero.
2. **O owner consegue contornar o consentimento** trocando temporariamente o cliente do medidor para uma carteira própria: reproduzido.
3. **Revogar a versão ativa e ter a substituição recusada pelo cliente bloqueia as leituras indefinidamente**: reproduzido.
4. **A cobrança é atribuída ao cliente atual**, mesmo que as leituras cobradas sejam de um período anterior à troca de cliente: confirmado pela leitura do código.

Também há uma lacuna de **auditabilidade independente**: a assinatura Ed25519 do dispositivo é verificada só pelo Oracle e não fica on-chain nem em evento; um terceiro que audite a chain precisa confiar no Oracle para saber se a leitura veio do dispositivo.

Nenhum achado foi classificado como **P0**: não há vulnerabilidade explorável por terceiro que comprometa fundos ou dados no ambiente de demonstração sem antes comprometer o owner, o Oracle ou a VPS. Para um piloto, porém, a configuração de infraestrutura (Oracle exposto à internet na mesma rede do Anvil com conta owner desbloqueada e métodos administrativos acessíveis) e a ausência de assinatura do binário OTA passam a ser bloqueantes.

Do ponto de vista regulatório, o protótipo **não pode substituir um medidor de faturamento** no Brasil: medidores eletrônicos usados em faturamento estão sujeitos a regulamento técnico metrológico do Inmetro (aprovação de modelo, verificação inicial e requisitos de segurança de software e hardware) e às regras da ANEEL (REN 1.000/2021 e PRODIST Módulo 5), que atribuem a medição para faturamento à distribuidora. Como monitor experimental paralelo ao medidor oficial, sem faturar ninguém, as obrigações relevantes concentram-se em segurança elétrica, LGPD (o histórico de consumo de uma residência é dado pessoal) e transparência sobre a natureza demonstrativa das "cobranças" em ETH.

---

## 3. Conclusões principais

| # | Conclusão | Evidência | Classificação |
|---|---|---|---|
| C1 | A cadeia criptográfica dispositivo → Oracle → contrato está implementada e testada | `services/oracle/src/server.ts`, `authentication.ts`, `blockchain.ts`; `contracts/src/EnergyRegistry.sol::recordReading`; testes de integração do Oracle (`test/integration.test.ts`) | Pronto para demonstração |
| C2 | Nenhuma leitura de sensor real foi registrada; precisão desconhecida | `firmware/esp32/src/config.h:167-168` (`SIMULATION`, `calibrationValid = false`) | Limitação conhecida |
| C3 | A aprovação de firmware/período não fixa o valor aprovado | `EnergyRegistry.sol:670-676`, `730-736`; reprodução §8.2 | ~~**Confirmado**~~ → **Corrigido (SC-1; situação em 2026-10-23)** |
| C4 | O consentimento do cliente não vincula o owner | `setMeterCustomer` (`:444-458`); reprodução §8.2 | ~~**Confirmado** (limitação estrutural)~~ → **Mitigado (SC-2; situação em 2026-10-23)** |
| C5 | Revogação da versão ativa + recusa do cliente = leituras bloqueadas sem saída | `revokeFirmware` (`:638`), `recordReading` (`:786`), `_checkFirmwareChange` (`:947`); reprodução §8.2 | ~~**Confirmado**~~ → **Mitigado (SC-3; situação em 2026-10-23)** |
| C6 | Cobrança vai para o cliente atual, não para o cliente do período | `_buildBill` (`:549`) | ~~**Confirmado**~~ → **Corrigido (SC-4; situação em 2026-10-23)** |
| C7 | A autenticidade da origem das leituras não é verificável só pela chain | `recordReading` não recebe a assinatura; evento `ReadingRecorded` não a inclui | **Confirmado** |
| C8 | O OTA garante integridade do binário em relação ao hash on-chain, mas não autenticidade do publicador contra um Oracle/VPS comprometido | `firmware/esp32/src/ota.cpp:140`; `docs/ota-remoto.md` §6 | Limitação conhecida (já documentada) |
| C9 | Binário publicado com versão embutida diferente da on-chain causa reinstalação a cada 5 min | `main.cpp:136-154`, `ota.cpp:190-238` | **Provável** (lógica confirmada, não reproduzida) |
| C10 | A "imutabilidade" depende do operador: Anvil único, controlado pela distribuidora | `compose.vps.yaml`, `vps-up.sh --fresh` | Limitação conhecida |
| C11 | O custo dominante é `recordReading` (~245 mil gas na mediana dos testes) e `createBill` | `forge test --gas-report` (§11) | Medido |
| C12 | Para faturamento oficial, faltam aprovação de modelo Inmetro, integração ao processo regulado da distribuidora, moeda de curso legal e processo de contestação | §14 | Requisito regulatório |

---

## 4. O que o projeto pretende resolver

**Problema declarado** (`README.md`, `CLAUDE.md`): a medição de energia é um fato físico; a blockchain não prova que o sensor está correto, instalado e íntegro (*Oracle Problem*). A proposta é estreitar essa lacuna com: identidade criptográfica por dispositivo, comunicação autenticada, firmware rastreável e registro on-chain auditável.

**Pergunta de pesquisa**: como integrar dispositivos IoT de monitoramento a uma arquitetura com atualização segura de firmware, Oracle e blockchain, garantindo rastreabilidade das versões de software e auditabilidade das medições?

É importante separar seis propriedades, porque cada mecanismo do projeto atua em uma delas e nenhum atua em todas:

| Propriedade | Mecanismo no projeto | Protege contra | Não protege contra |
|---|---|---|---|
| 1. Autenticidade do dispositivo | Ed25519 por leitura + mTLS P-256 + vínculo on-chain `deviceId`↔`meterId`↔chave | Terceiros forjando leituras em nome do medidor | Extração física da chave (NVS sem criptografia), firmware adulterado no próprio dispositivo |
| 2. Integridade em trânsito | TLS/mTLS + assinatura sobre texto canônico | Alteração de campos entre ESP32 e Oracle | Alteração pelo próprio Oracle depois da verificação (o contrato não verifica a assinatura) |
| 3. Correção dos cálculos | `sensor_math.cpp` + testes nativos | Erros de implementação cobertos por teste | Erros de modelo físico e de calibração |
| 4. Precisão física | Calibração (pendente) | — | Tudo: sem calibração não há afirmação de precisão |
| 5. Autorização de registro | `onlyOracle`, medidor ativo, firmware autorizado, monotonicidade | Contas não autorizadas, replay, regressão de contador | O próprio Oracle autorizado gravando dados falsos e coerentes |
| 6. Imutabilidade pós-registro | Chain EVM | Edição casual de registros por aplicações | O operador do Anvil (reset, `--fresh`, métodos administrativos) |

A assinatura digital prova **quem** produziu a mensagem, não **que** a medição está correta. O projeto, no estado atual, contribui fortemente em 1, 2 e 5, parcialmente em 3 e 6, e não contribui ainda em 4.

---

## 5. Arquitetura atual comprovada

### 5.1 Diagrama de componentes

```mermaid
flowchart LR
  subgraph Campo
    S[ZMPT101B GPIO35\nZMCT103C GPIO34] --> E[ESP32-WROOM-32\nfirmware Arduino]
  end
  subgraph VPS["VPS (Docker, rede 'tcc')"]
    O1[Oracle :3001\nmTLS leituras + /device-config]
    O2[Oracle :3002\nenrollment HTTPS + token]
    OTA[OTA :3443\nGET /firmware/&lt;v&gt;.bin]
    A[(Anvil chain 31337\nEnergyRegistry)]
    G[RPC Gateway\nallowlist JSON-RPC]
    CF[cloudflared]
    C[dApp Client]
    D[dApp Distributor]
  end
  E -- "HTTPS+mTLS, leitura assinada Ed25519" --> O1
  E -- "HTTPS, token + prova Ed25519 + CSR" --> O2
  E -- "HTTPS (CA fixada), binário" --> OTA
  O1 -- "recordReading / reportRunningFirmware" --> A
  O2 -- "provisionDevice" --> A
  W[Carteiras dos usuários] -- "eth_sendRawTransaction" --> CF --> G --> A
  CF --> C & D
  ADM[Operador: sign-client-csr.sh offline] -. certificado .-> E
```

### 5.2 Fluxo de dados por etapa

| Etapa | Componente | Entrada → Saída | Chave/identidade | Validações | Estado persistido | Falhas possíveis e quem detecta |
|---|---|---|---|---|---|---|
| 1. Aquisição | ESP32 `sensors.cpp::collectSamples` | ADC 12 bits, 4000 amostras a 4 kHz (1 s) a cada 10 s → amostras brutas | — | Detecção de clipping só no `SENSOR_TEST` | — | Saturação, ruído, defasagem V/I: **ninguém detecta** em `REAL` (só o diagnóstico serial) |
| 2. Processamento | `sensor_math.cpp`, `measurement.cpp`, `report_scheduler.cpp` | Amostras → Vrms, Irms, P (média de v·i), FP = P/S, energia Σ P·Δt | — | `calibrationValid` como gate; FP truncado em [0,1]; potência negativa vira 0 | Contador em mWh na NVS a cada 5 min e antes de OTA | Reset entre checkpoints perde até 5 min de energia; inversão do TC zera potência silenciosamente |
| 3. Mensagem | `protocol.cpp`, `main.cpp::OracleReadingSender` | Medição + `sequence` reservada → texto canônico → SHA-256 → Ed25519 | Ed25519 privada na NVS | `sequence` reservada e persistida **antes** do envio | `sequence` na NVS | Falha de escrita na NVS bloqueia envio (fail-safe) |
| 4. Enrollment | `main.cpp::attemptEnrollment` → Oracle `enrollDevice` | Token (via serial), chave pública, prova Ed25519, CSR P-256 → `provisionDevice` | Token de uso único; Ed25519; P-256 | Token válido e do `meterId`; `deviceId` on-chain; prova; CSR (SAN); medidor ativo e sem chave | Chave pública on-chain; CSR em disco do Oracle; token consumido | Certificado emitido offline pelo operador (`sign-client-csr.sh`) |
| 5. Comunicação | `transport.cpp` | JSON → `POST /readings` | Certificado de cliente P-256; CA do Oracle fixada | Sem `setInsecure()`; timeouts | Payload em RAM até resultado | 5xx/timeout → reenvio do mesmo payload; 4xx → descarta e gera novo após 5 min |
| 6. Oracle | `server.ts`, `validation.ts`, `authentication.ts` | Payload → `ValidatedReading` | SAN `urn:tcc:device:<id>` | SAN = `deviceId` do corpo = `meterId` on-chain; medidor ativo e provisionado; assinatura; formatos e limites | Nenhum registro off-chain (só mapa de envio pendente em memória) | Lock por dispositivo só dentro de um processo |
| 7. Transação | `blockchain.ts::recordReading` | Leitura → `simulateContract` em `pending` → `writeContract` → recibo | Chave EOA do Oracle (`ORACLE_PRIVATE_KEY`) | Reconciliação idempotente (mesma `sequence` + `dataHash` = já registrada) | Mapa `pendingSubmissions` (memória) | Timeout → 504 e reenvio sem duplicar |
| 8. Contrato | `EnergyRegistry::recordReading` | Campos + `dataHash` | `msg.sender ∈ authorizedOracles` | Ativo; firmware alvo autorizado; `sequence`/`timestamp` estritamente crescentes; timestamp ≤ bloco + 5 min; FP ≤ 1000; latch; energia não decrescente; `dataHash` recalculado | `readings[meterId]`, `Meter.last*` | Reverte com erro customizado |
| 9. Registro | Eventos `ReadingRecorded`, `EnergySummaryRecorded` | — | — | — | Logs | — |
| 10. Consulta | dApps (`registry.ts`) | `getReadingCount` + `getReading(i)` por índice; `getContractEvents` desde o bloco 0 | Nenhuma (leitura pública) | — | — | Custo de RPC cresce linearmente com o histórico |
| 11. Cobrança | Distributor `billing/batch.ts` → `createBill`; Client → `payBill` | Índices de leitura → `Bill`; ETH → owner | Owner (distribuidora); carteira do cliente | Cliente associado; tarifa; índices; vencimento futuro; sem sobreposição; consumo > 0; pagamento exato pelo cliente | `bills`, índices por medidor/cliente | Sem cancelamento/correção de cobrança |
| 12. OTA | §7 | — | — | — | — | — |

### 5.3 Sequência de leitura (caminho feliz e reenvio)

```mermaid
sequenceDiagram
  participant E as ESP32
  participant O as Oracle (mTLS :3001)
  participant R as EnergyRegistry
  E->>E: reserva sequence n (NVS) e assina SHA-256(texto canônico)
  E->>O: POST /readings (cert P-256, JSON + assinatura)
  O->>O: SAN == deviceId == meterId on-chain; ativo; provisionado
  O->>R: getMeter / meterForDeviceId
  O->>O: verifica Ed25519 com publicKey on-chain
  O->>R: simulate(pending) + recordReading(..., dataHash)
  alt recibo dentro do timeout
    R-->>O: sucesso
    O-->>E: 201 recorded
  else timeout
    O-->>E: 504 (reenviar o mesmo payload)
    E->>O: reenvio idêntico
    O->>R: getLatestReading (sequence n, dataHash igual?)
    O-->>E: 200 already-recorded
  end
```

---

## 6. Inventário dos componentes e status de implementação

| Funcionalidade | Status | Evidência |
|---|---|---|
| Contrato `EnergyRegistry` (medidores, identidade, firmware, propostas, leituras, tarifas, cobranças) | **Implementado e testado** | 67 testes Foundry passando (execução em 2026-10-22); 77 em 2026-10-23 |
| Oracle (validação, enrollment, idempotência) | **Implementado e testado** | `services/oracle/test/*.test.ts`, suíte de integração com Anvil |
| Assinatura Ed25519 e mTLS | **Implementado; validado em bancada** | `docs/seguranca.md` §4 (ESP32-001 reprovisionado na VPS, `sequence = 1` aceita) |
| OTA com hash on-chain, rollback, piso de `securityVersion` | **Implementado; validado em bancada** | `docs/ota-remoto.md` §9 (10 cenários, 2026-10-19). Esta auditoria não refez os ensaios |
| Persistência do contador e da `sequence` | **Implementado**; testes nativos | `test/test_scheduler` |
| Aquisição de V e I com ZMPT101B/ZMCT103C | **Parcial**: código existe, sensores respondem em bancada; nenhuma leitura real transmitida | `config.h:167-168` |
| Calibração | **Pendente** | `calibrationValid = false`; fatores = 1.0 |
| Potência ativa, FP, energia | **Implementado em software, não validado fisicamente** | `sensor_math.cpp`; testes `test_sensor_math` só com sinais sintéticos |
| Tarifa, cobrança e pagamento em ETH | **Implementado e testado (demonstração)** | Testes Foundry de faturamento; integração dos dApps |
| dApps Client e Distributor | **Implementado e testado** | Vitest unitário + integração com Anvil |
| Consentimento do cliente | **Implementado com lacunas** (§8.2) | Testes `test_Customer*`; reproduções desta auditoria |
| Versão em execução on-chain | **Implementado, autodeclarado** | `reportRunningFirmware` |
| Secure Boot V2 | **Apenas preparado** (env `esp32dev_secureboot`, não gravado em eFuse) | `platformio.ini`; `docs/ota-remoto.md` §9 |
| Assinatura do binário OTA | **Apenas documentado como roadmap** | `docs/seguranca.md` §1 |
| Tamper | **Simulado** (comando serial) | `tamper_simulator.cpp` |
| Cotação ETH/BRL | **Implementado, informativo** (CoinGecko, não registrado on-chain) | `packages/ui/src/quote/ethBrl.ts` |
| Monitoramento, backup, rotação de chaves | **Não implementado** | — |

---

## 7. Auditoria do fluxo OTA e do firmware

### 7.1 Fluxo real, da produção à confirmação

```mermaid
sequenceDiagram
  autonumber
  participant Dev as Operador
  participant P as publish-firmware.py
  participant OTA as Servidor OTA
  participant D as dApp Distributor (owner)
  participant R as EnergyRegistry
  participant C as dApp Client (cliente)
  participant O as Oracle
  participant E as ESP32
  Dev->>Dev: pio run -e esp32dev (FIRMWARE_VERSION, FIRMWARE_SECURITY_VERSION via -D)
  Dev->>P: publish-firmware.py 1.2.0
  P->>OTA: copia para firmware/10200.bin e imprime SHA-256
  Dev->>D: registra versão 10200, hash, securityVersion, descrição
  D->>R: registerFirmware + authorizeFirmware
  alt medidor sem cliente
    D->>R: setMeterFirmware(meter, 10200)
  else com cliente
    D->>R: proposeMeterFirmware(meter, 10200)
    C->>R: approveMeterFirmware(meter)  (ou enforce após 7 dias se segurança)
  end
  loop a cada 5 min
    E->>O: POST /device-config {runningFirmwareVersion}
    O->>R: getMeter, getFirmware, reportIntervalSeconds
    O-->>E: {targetFirmware: version, sha256, securityVersion} (null se revogado)
    O->>R: reportRunningFirmware (se mudou)
  end
  E->>E: shouldInstallFirmware (≠ running, ≠ failed, sec ≥ piso NVS) e retry vencido
  E->>E: checkpoint de energia
  E->>OTA: GET /firmware/10200.bin (TLS com CA fixada)
  E->>E: grava na partição OTA e calcula SHA-256 em streaming
  alt hash == on-chain
    E->>E: Update.end, attempt=10200, reboot (imagem PENDING_VERIFY)
    E->>O: /device-config dentro de 10 min
    O-->>E: 200 → esp_ota_mark_app_valid_cancel_rollback, eleva piso
  else hash diferente
    E->>E: Update.abort, failed=10200 (não tenta de novo)
  else sem Oracle por 10 min após boot
    E->>E: mark_invalid_rollback_and_reboot → imagem anterior marca 10200 como falha
  end
```

**Transições de estado da imagem** (`ota.cpp`):

```mermaid
stateDiagram-v2
  [*] --> Valida
  Valida --> Baixando: alvo ≠ running, ≠ failed, sec ≥ piso
  Baixando --> Valida: falha de rede/escrita (backoff 10 min..6 h)
  Baixando --> FalhaDefinitiva: SHA-256 ≠ on-chain
  Baixando --> PendingVerify: Update.end + reboot
  PendingVerify --> Valida: /device-config 200 (confirma, eleva piso)
  PendingVerify --> Rollback: 10 min sem Oracle ou reset antes de confirmar*
  Rollback --> FalhaDefinitiva: imagem anterior marca a versão como falha
  FalhaDefinitiva --> Valida: só um alvo com outro número de versão
```

\* Reset durante `PENDING_VERIFY` leva o bootloader a abortar a imagem se `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE` estiver ativo; o repositório afirma isso a partir do `sdkconfig` do pacote Arduino-ESP32 2.0.17, **sem ensaio em hardware desse caso** (`docs/ota-remoto.md` §6).

**Autoridade que decide o firmware permitido**: o `owner` do contrato (catálogo, autorização, proposta) e, com cliente associado, a carteira do cliente (aprovação), salvo atualização de segurança. Essa autoridade **é aplicada na distribuição**, porque o Oracle só entrega ao dispositivo o alvo vigente e autorizado (`blockchain.ts::getDeviceConfig`), e o ESP32 só grava um binário cujo SHA-256 coincide com o entregue. Mas a aplicação depende da honestidade do Oracle: o dispositivo não verifica nada contra a chain diretamente nem contra uma assinatura do publicador.

### 7.2 Integridade, autenticidade e autorização

| Aspecto | Situação | Comentário |
|---|---|---|
| Canal ESP32 → OTA | TLS ≥ 1.2, CA fixada (`tls_ota_ca.h`), servidor não autentica o cliente | Adequado; o binário não é segredo |
| Integridade do binário | SHA-256 em streaming comparado ao hash on-chain (`ota.cpp:140`) | **Correto e testado em bancada** (cenários 4 e 8) |
| Autenticidade do publicador | **Ausente no dispositivo.** Equivale a "o owner registrou esse hash" **se** o Oracle for honesto | Hash ≠ assinatura: quem controla o hash entregue controla o que é instalado |
| Autenticidade do "manifesto" | O manifesto é a resposta do `/device-config` (mTLS, CA do Oracle fixada). Não é assinado | Oracle comprometido pode indicar qualquer hash/versão |
| Associação versão ↔ hash ↔ arquivo | Versão = caminho `/firmware/<v>.bin`; hash on-chain. **A versão embutida no binário não é verificada** | Ver achado OTA-2 |
| Autorização por medidor | `Meter.firmwareVersion` é por medidor; o Oracle serve o alvo do medidor do certificado | Correto |
| Revogação | Alvo revogado → `targetFirmware: null`, e leituras rejeitadas on-chain | Não remove firmware já instalado (sem efeito no dispositivo além de parar de oferecer); ver achado SC-3 |
| Servidor OTA servindo versão diferente | Detectado pelo hash | Correto |
| Manifesto antigo ainda válido | O dispositivo consulta o estado atual a cada 5 min; não há manifesto com validade | Um Oracle malicioso pode "congelar" uma versão antiga; detectável on-chain pelo `runningFirmwareVersion` |
| Downgrade | Contrato bloqueia `securityVersion` menor; dispositivo bloqueia abaixo do piso NVS. **Mesmo nível com versão menor é permitido** (cenário 6 da bancada) | Comportamento intencional; documentar |
| Atualizações concorrentes/fora de ordem | Uma proposta por medidor; o dispositivo instala só o alvo corrente | Sem problema identificado |
| Substituição do artefato durante/depois do download | Hash calculado sobre os bytes efetivamente gravados | Protegido. Depois da instalação, sem Secure Boot, quem tem acesso físico regrava a flash |
| Chave de assinatura de firmware | **Não existe** (env Secure Boot preparado, sem eFuse) | A "chave" efetiva é a do owner on-chain + a integridade do Oracle |
| Separação de chaves | Ed25519 (leituras) ≠ P-256 (mTLS) ≠ owner (contrato) ≠ Oracle (transações) | Correta |

**Cenário de ataque central (Limitação conhecida, já registrada em `docs/ota-remoto.md` §6)**: Oracle e OTA rodam na mesma VPS (`compose.vps.yaml`). Quem compromete a VPS pode publicar um binário malicioso no diretório do OTA e fazer o Oracle anunciar o hash dele: **toda a frota instala**, porque não há assinatura verificada pelo dispositivo nem Secure Boot. O contrato registraria depois uma `runningFirmwareVersion` autodeclarada, que o firmware malicioso pode falsificar. Para o protótipo acadêmico, isso é aceitável se delimitado; para um piloto, é bloqueante.

**Correção mínima recomendada (P2 para a defesa, P1 para piloto)**: assinatura Ed25519 do binário (ou do par `versão‖SHA-256‖securityVersion`) com uma chave de publicação offline cuja chave pública é compilada no firmware; o ESP32 verifica a assinatura além do hash. Isso remove o Oracle e a VPS da base de confiança do OTA sem colocar o download na blockchain. O hash on-chain continua sendo a evidência auditável do que foi autorizado. Impacto: nenhum em gas; +64 bytes de assinatura por versão (pode ir num arquivo `.sig` ao lado do `.bin`); complexidade operacional moderada (guarda da chave offline). O Secure Boot V2 já preparado é a alternativa no nível do bootloader, mas grava eFuses irreversivelmente, então é trabalho futuro.

### 7.3 Instalação, falhas e recuperação

| Situação | Comportamento real | Evidência | Avaliação |
|---|---|---|---|
| Queda de energia durante o download | A partição inativa fica incompleta; a imagem ativa não muda; no boot seguinte o alvo é tentado de novo | `Update` grava na partição OTA inativa | Correto (não ensaiado em bancada) |
| Perda de conexão / download incompleto | `received != expectedSize` → `Update.abort()`, backoff 10 min → 6 h | `ota.cpp:135-139`, `ota_version.cpp:33` | Correto; B7 corrigido |
| Binário corrompido / hash incorreto | Abort e marcação definitiva da versão | `ota.cpp:140-147`; bancada 4 e 8 | Correto |
| Assinatura inválida | Não aplicável (não há assinatura) | — | Lacuna (roadmap) |
| Versão desconhecida | Oracle só serve versões registradas e autorizadas; OTA responde 404 se faltar arquivo → falha transitória | `server.py:51`; `ota.cpp:90` | Correto, com backoff |
| Versão revogada | Não é oferecida | `getDeviceConfig` | Correto |
| Falha na inicialização do firmware novo | Rollback do bootloader (se habilitado) ou pelo timeout de 10 min | `main.cpp:382`; bancada 7 | Correto para "não alcança o Oracle". Não detecta firmware que alcança o Oracle mas mede errado |
| Reinicializações repetidas | Sem contador de boots; depende do bootloader | — | **Provável** que funcione; não ensaiado |
| Reinstalar versão antiga | Permitido se `securityVersion` ≥ piso | `shouldInstallFirmware` | Intencional |
| Falha ao comunicar o resultado | A confirmação ocorre na resposta 200; o registro on-chain da versão é melhor esforço e repetido na próxima consulta | `server.ts:188-201` | Correto |

**Achado OTA-2 — versão embutida no binário diferente da versão on-chain (Provável, gravidade Média para operação).** Se o operador publicar em `firmware/10200.bin` um build compilado com `FIRMWARE_VERSION "1.0.1"`, o ESP32 instala (hash confere), reinicia e passa a relatar `10001`. Como `confirmRunningFirmware()` remove a chave `attempt` (`ota.cpp:237`) e o caminho `beginOtaState` só compara `attempt` com a versão em execução quando a imagem **não** está em `PENDING_VERIFY` (`ota.cpp:194-205`), a próxima consulta vê `target 10200 ≠ running 10001`, `10200` não está marcada como falha, e o dispositivo **baixa e regrava a mesma imagem a cada 5 minutos**, indefinidamente, com desgaste de flash e tráfego. O mesmo vale para `FIRMWARE_SECURITY_VERSION` divergente do `securityVersion` on-chain (o piso local ficaria abaixo do esperado). `publish-firmware.py` recebe a versão como argumento e não lê a versão do binário.
- *Correção mínima*: antes do `ESP.restart()`, ler o `esp_app_desc_t` da partição recém-gravada (`esp_ota_get_partition_description`) e abortar se `version` ≠ alvo; no `publish-firmware.py`, extrair a string de versão do binário e recusar divergência. *Teste*: teste nativo do critério + ensaio de bancada publicando um build com versão errada.

**Continuidade da medição durante OTA**: o download (até ~1 MB, timeout de I/O 15 s) roda dentro de `loop()`, bloqueando `measureIfDue()`. O contador é salvo antes da instalação (`checkpointNow`). Depois do reboot, `lastMeasurementAt` recomeça em `millis()`, então o intervalo do download e do reboot **não é integrado** (energia não contabilizada). Com 220 W simulados e ~1 min de indisponibilidade, a perda é da ordem de 3–4 Wh por atualização (estimativa aritmética, não medida). É pequena, mas deve aparecer na análise de erro.

### 7.4 Controle remoto e política de atualização

- **Quem inicia**: o dispositivo, por *polling* a cada 5 min (`configSyncIntervalMs`), não por *push*. Adequado para NAT residencial.
- **Decisão**: contrato (versão vigente por medidor) + regras locais (piso, falhas, backoff).
- **Atualização de segurança**: definida unicamente por `securityVersion` maior que o da versão ativa (`proposeMeterFirmware`, `:661-663`). **O owner escolhe esse número ao registrar a versão**, então qualquer atualização pode ser marcada como "de segurança" e aplicada sem consentimento após 7 dias, além de elevar permanentemente o piso de anti-rollback. Isso é uma **Limitação conhecida** de governança: o aviso público e as notas (`description`) dão transparência, mas não há critério verificável do que é "segurança".
- **Mudança entre consulta e instalação**: o dispositivo instala o alvo recebido na consulta; se a versão for revogada durante o download, a imagem ainda é instalada, e só a consulta seguinte deixa de oferecer. O contrato passa a rejeitar leituras (alvo revogado). Risco baixo.
- **Contrato × OTA divergentes**: o OTA não decide nada; divergência resulta em 404 ou hash incorreto, ambos tratados.
- **O OTA consegue contornar as regras?** Sozinho, não. **OTA + Oracle (mesma VPS), sim** (§7.2).
- **Identificar dispositivos atrasados**: possível comparando `Meter.firmwareVersion` (alvo) com `runningFirmwareVersion` (autodeclarada) e os eventos `RunningFirmwareReported`. O dApp não mostra que uma versão sofreu rollback (`docs/ota-remoto.md` §6).
- **Implantação gradual / interrupção**: implícita (a versão é por medidor, então o owner pode propor a um subconjunto); não há métrica de falha agregada nem "pausa de campanha". Para um protótipo, suficiente.

**O que manter fora da cadeia e o que registrar on-chain**: o binário, o download, o backoff e o rollback devem continuar fora da cadeia. On-chain, o que agrega auditabilidade é: hash e `securityVersion` autorizados (já existe), a decisão do cliente (já existe), a versão relatada (já existe) e, como melhoria, o **resultado da tentativa** (instalada/rollback/hash divergente), que hoje só aparece no serial. Não há justificativa para colocar o binário ou o download na blockchain.

### 7.5 Resumo dos achados de OTA

| ID | Achado | Classificação | Gravidade | Correção mínima | Impacto (gas / rede / armazenamento / operação) |
|---|---|---|---|---|---|
| OTA-1 | Sem assinatura do publicador; Oracle+OTA na mesma VPS podem instalar qualquer binário | Limitação conhecida | Alta para piloto; aceitável na demo se declarada | Assinatura Ed25519 offline verificada no ESP32 | 0 gas; +64 B/versão; guarda de chave offline |
| OTA-2 | Versão embutida não conferida → reinstalação em loop | Provável | Média (operação) | Conferir `esp_app_desc` antes do reboot; script valida versão | 0 gas; elimina tráfego repetido |
| OTA-3 | "Segurança" = número escolhido pelo owner | Limitação conhecida | Média (governança) | Documentar; opcionalmente exigir `description` com referência a CVE/aviso | — |
| OTA-4 | Resultado de rollback/hash divergente não chega ao dApp | Melhoria recomendada | Baixa | Campo `lastOtaFailure` no `/device-config` e evento ou log do Oracle | +1 tx por falha, se on-chain |
| OTA-5 | Critério de saúde = alcançar o Oracle | Limitação conhecida | Baixa | Documentar; opcional: exigir uma medição válida antes de confirmar | — |
| OTA-6 | Energia do intervalo de download/reboot não integrada | Limitação conhecida | Baixa | Registrar duração da indisponibilidade; incluir na análise de erro | — |

---

## 8. Auditoria do smart contract

Arquivo: `contracts/src/EnergyRegistry.sol` (1000 linhas, Solidity `^0.8.13`, otimizador 200 runs). Sem `assembly`, sem herança, `owner` imutável, NatSpec completo. A legibilidade é alta e coerente com a diretriz do projeto.

### 8.1 Controle de acesso

| Função | Quem pode | Observação |
|---|---|---|
| `pause/unpause`, `authorizeOracle/revokeOracle`, `registerMeter`, `activate/deactivateMeter`, `setDeviceIdentity`, `setMeterCustomer`, `setTariff`, `createBill`, `registerFirmware`, `authorize/revokeFirmware`, `setMeterFirmware`, `propose*`, `cancelMeterProposals`, `setMeterReportInterval` | `owner` | Correto. `owner` é imutável: **não há transferência nem recuperação** se a chave for perdida ou comprometida |
| `provisionDevice`, `recordReading`, `reportRunningFirmware` | Oracle autorizado, contrato não pausado | Correto |
| `approve/reject*` | `customerForMeter[meterId]` | Correto, mas ver SC-1 e SC-2 |
| `enforceMeterFirmware` | Qualquer conta, após o aviso | Correto e testado |
| `payBill` | Cliente da cobrança, valor exato | Correto; funciona com o contrato pausado (adequado) |
| Leituras (`get*`) | Público | Todo o histórico é público por natureza da chain (ver §14.4) |

As verificações do frontend (ex.: `AccessGate.tsx`) são só de UX; o contrato impõe as regras. Não foi encontrada função com permissão mais ampla que a pretendida.

### 8.2 Problemas de lógica confirmados

> A reprodução abaixo é a do contrato analisado (`cdcff96`). Os cenários A, B e C não se reproduzem mais como descritos na `main` atual: ver §1.1.

**Reprodução**: Anvil efêmero na porta 18777, contrato recém-implantado com contas de desenvolvimento do Anvil (#0 = owner, #1 = cliente), comandos `cast send`. Saída resumida:

```text
--- A (consentimento)
REVERT setMeterFirmware          ← CustomerConsentRequired, como esperado
ok     setMeterCustomer(1, owner)
ok     proposeMeterFirmware(1, 10100)
ok     approveMeterFirmware(1)   ← assinado pelo owner
ok     setMeterCustomer(1, cliente original)
A: firmware vigente = 10100; cliente = cliente original
--- B (aprovação não fixa a versão)
ok     proposeMeterFirmware(1, 10200)
ok     proposeMeterFirmware(1, 10300)   ← substitui antes da decisão
ok     approveMeterFirmware(1)          ← assinado pelo cliente
B: firmware vigente = 10300
--- C (revogação + recusa)
ok     revokeFirmware(10300)            ← versão ativa
ok     proposeMeterFirmware(1, 10301); ok rejectMeterFirmware(1)
REVERT recordReading(...)               ← erro customizado; pelo código, FirmwareNotAuthorized
C: firmware vigente = 10300 (revogado)
```

#### SC-1 — Aprovação vinculada ao medidor, não à proposta (Confirmado; gravidade Média)

> **Situação (2026-10-23): corrigido** em `dc400a2` (`v0.23.0`, implantado na VPS). A decisão do cliente recebe o valor visto e reverte com `ProposalChanged`.

`approveMeterFirmware(uint256 meterId)` (`:670`) lê `_pendingFirmware(meterId).version` no momento da execução. `proposeMeterFirmware` substitui a proposta sem restrição (`:664`). Se o owner substituir a proposta enquanto a transação de aprovação do cliente está pendente (por má-fé ou por coincidência operacional), **o cliente aprova uma versão que não viu**. O mesmo vale para `approveMeterReportInterval` e para `reject*` (recusar uma proposta diferente). Em um Anvil controlado pelo operador, a ordenação das transações também é controlada por ele.
- *Correção*: `approveMeterFirmware(meterId, expectedVersion)` e `approveMeterReportInterval(meterId, expectedInterval)` que revertem se a proposta mudou (ou um `proposalId` incremental). Muda a ABI (regenerar `packages/abi`, ajustar dApps; migração da VPS conforme `docs/leitura-consolidada.md` §7).
- *Teste*: proposta A, proposta B, aprovação esperando A → reverte; fuzz sobre sequências proposta/aprovação.
- *Gas*: +~200 gas por aprovação (um parâmetro e uma comparação).

#### SC-2 — O owner contorna o consentimento trocando o cliente (Confirmado; limitação estrutural)

> **Situação (2026-10-23): mitigado** em `71e0f61`. A troca de um cliente associado exige 7 dias de aviso público (ou anuência do cliente atual). O owner ainda pode trocar o titular, mas não no mesmo bloco nem sem aviso.

`setMeterCustomer` é `onlyOwner` e aceita qualquer endereço não nulo (`:444-458`). O owner pode associar uma carteira própria, propor, aprovar e devolver o cliente original. A proteção de B4 (cancelar propostas na troca) **não impede** isso, porque a proposta é feita depois da troca. Os eventos `CustomerAssigned` deixam o rastro, então o abuso é **auditável, não impedido**.
- *Impacto acadêmico*: a frase "consentimento imposto pelo contrato" (`docs/seguranca.md` §1, `docs/ota-remoto.md` §2.1) é verdadeira contra terceiros, não contra a distribuidora.
- *Correção mínima*: documentar como limitação (o owner é parte interessada e controla o cadastro de clientes). *Mitigação opcional*: troca de cliente em dois passos (o novo cliente aceita) **e** carência após a troca antes que propostas possam ser aprovadas, ou registrar no dApp do cliente o histórico de trocas. Nenhuma mitigação elimina o poder do owner enquanto ele controlar o cadastro.

#### SC-3 — Revogar a versão ativa pode bloquear as leituras indefinidamente (Confirmado; gravidade Média)

> **Situação (2026-10-23): mitigado** em `0d08d35` (opção a). A substituta é obrigatória e pode ser aplicada por qualquer conta após 7 dias; as leituras ficam bloqueadas no máximo durante o aviso.

`recordReading` exige que o **alvo** (`meter.firmwareVersion`) esteja autorizado (`:786`). Se a versão ativa é revogada, o medidor com cliente só sai do estado por proposta aprovada, ou por proposta "de segurança" (nível maior) após 7 dias. Se a substituta tem o mesmo nível e o cliente recusa, **não há caminho**: as leituras são rejeitadas para sempre, inclusive leituras de tamper. O dispositivo segue acumulando energia (o contador cumulativo preserva o total), mas o histórico on-chain fica com uma lacuna e o faturamento para. `docs/ota-remoto.md` §6 já menciona o bloqueio, mas não o caso sem saída.
- *Correção mínima (escolher uma e documentar)*: (a) revogar a versão ativa transforma a substituição em obrigatória com aviso (como segurança); (b) aceitar leituras de medidor cujo alvo foi revogado, marcando-as com um campo/evento, porque registrar a leitura é justamente o fato auditável (o contrato já faz esse raciocínio em `reportRunningFirmware`, `:748`).
- *Teste*: revogar ativa → recusar substituta → leitura deve ter comportamento definido.

#### SC-4 — Cobrança atribuída ao cliente atual, independentemente do período (Confirmado por leitura do código; gravidade Média)

> **Situação (2026-10-23): corrigido** em `1225122` (`customerSinceReadingIndex`, `ReadingsBeforeCustomerPeriod`).

`_buildBill` usa `customerForMeter[meterId]` no momento da criação (`:549`) e não verifica quando esse cliente foi associado. Após uma mudança de titularidade, leituras anteriores ainda não cobradas podem ser cobradas do **novo** cliente. Em faturamento real, isso é cobrança indevida (ver §14.5). O dApp (`batch.ts::planNextBill`) também não verifica isso.
- *Correção*: registrar `customerSinceReadingIndex[meterId] = readings[meterId].length` em `setMeterCustomer` e exigir `startReadingIndex >= customerSinceReadingIndex` em `_buildBill` (ou permitir só o fechamento do cliente anterior antes da troca).
- *Gas*: +1 SSTORE (~22 mil) por troca de cliente, +1 SLOAD (~2,1 mil) por cobrança.
- *Teste*: leituras → troca de cliente → cobrança que atravessa a troca deve reverter.

#### SC-5 — Sem cancelamento, estorno ou correção de cobrança (Limitação conhecida; gravidade Média para piloto)

> **Situação (2026-10-23): aberto.** **Atualização:** parcialmente tratado por `cancelBill` (cobrança não paga), descrito em `docs/contrato-inteligente.md` §4.6. Seguem abertos: correção/estorno de cobrança paga e contestação pelo cliente. Implantar na VPS exige migração com `--fresh` (ABI nova).

Não existe função para anular ou substituir uma `Bill`. Uma cobrança errada permanece e, como o intervalo fica marcado como cobrado, não pode ser refeita. Para a demonstração, aceitável; para qualquer uso com consumidores reais, é incompatível com o dever de corrigir e devolver valores cobrados indevidamente (§14.5).
- *Correção*: `voidBill(billId, reason)` pelo owner para cobranças não pagas (libera o intervalo, mantém o registro e emite evento) e um registro de crédito/estorno para cobranças pagas. Histórico nunca é apagado.

### 8.3 Consistência do estado: verificações sem defeito

| Tema | Verificação | Resultado |
|---|---|---|
| Leituras duplicadas / replay | `sequence` estritamente crescente; `timestamp` estritamente crescente | Correto; testado |
| Timestamp no futuro | ≤ bloco + 5 min | Correto; sem limite inferior além do anterior (primeira leitura pode ter timestamp antigo). Aceitável |
| Medidor errado | `dataHash` inclui `meterId`; Oracle confere SAN/`deviceId`/`meterId` | Correto |
| Contador decrescente | Rejeitado em `recordReading` e em `_buildBill` | Correto |
| Sobreposição de cobranças | Intervalos semiabertos; varredura só para preencher lacunas | Correto; 13 testes incluindo 2 de fuzz |
| Lacunas | Permitidas (intervalos fora de ordem e adjacentes) | Intencional e documentado |
| Mudança de tarifa | Tarifa congelada na cobrança | Correto; testado |
| Pagamento repetido / valor errado | `BillAlreadyPaid`, `IncorrectPaymentAmount` | Correto |
| Reentrância em `payBill` | Estado marcado antes de `call`; destino é o `owner` imutável | Sem risco identificado |
| Medidor inativo | Leituras e provisionamento bloqueados; cobrança permitida | Intencional (cobrar consumo já registrado) |
| Leitura com firmware não autorizado | Contrato verifica o **alvo**, não a versão em execução | Coerente com "versão autodeclarada"; documentar que a regra é sobre o alvo |
| Eventos × estado | `ReadingRecorded`/`EnergySummaryRecorded`/`BillCreated` coerentes com o persistido | Correto |

**Redundância identificada (Melhoria, gas)**: `billedReadingPeriods` (`:212`, `:492-493`, `:503`) nunca detecta um caso que `_revertIfPeriodOverlaps` não detecte. Um intervalo idêntico não vazio sempre se sobrepõe a si mesmo, e se `start < billedUntilReadingIndex` a varredura roda; se `start ≥ billedUntilReadingIndex`, nenhum intervalo existente pode ser idêntico. O mapeamento custa um SSTORE novo (~22 mil gas) por cobrança sem efeito na lógica. Remover exige reimplantação; ganho modesto.

### 8.4 Segurança Solidity/EVM

| Categoria | Avaliação |
|---|---|
| Controle de acesso | Adequado, exceto SC-1/SC-2 (lógica de governança) |
| Reentrância / chamadas externas | Só `payBill` faz chamada externa, ao `owner` imutável, após efeitos. Sem risco |
| Overflow / unidades | Solidity 0.8 (checked); `BillAmountOverflow` explícito; `uint16 powerFactor` ≤ 1000 |
| Timestamps | Usados em prazos (aviso de 7 dias) e tolerância de relógio; manipulação pelo minerador é irrelevante no Anvil, mas o operador controla o relógio do nó |
| Front-running | Relevante só para SC-1 |
| DoS / crescimento | `readings[meterId]` cresce sem limite, mas nenhum laço on-chain percorre leituras. A varredura de cobranças (`_revertIfPeriodOverlaps`) é O(nº de cobranças do medidor) só no preenchimento de lacunas; com 12 cobranças/ano é trivial. `getFirmwareVersions`, `getBillIdsFor*` devolvem arrays inteiros (só leitura) |
| Administração | `owner` imutável, sem *timelock*, sem *multisig*, sem recuperação. Perda da chave = contrato congelado administrativamente; comprometimento = controle total de tarifa, cobranças e firmware |
| Contrato não atualizável | Correção de defeito exige novo contrato e migração (histórico na VPS já foi descartado em 2026-10-21, `docs/seguranca.md` §4). Escolha legítima para TCC; registrar o custo |
| Compatibilidade ABI | `packages/abi` versionado; erro `MeterAlreadyRegistered` mantido sem uso para não quebrar a ABI |
| Ferramentas | `slither`/`aderyn` não instalados; não foram usados. `forge lint` reporta avisos já analisados em `docs/seguranca.md` §3 |

### 8.5 Correção do faturamento

1. **Tarifa**: `tariffWeiPerWh` inteiro, global (não por classe de consumidor nem por bandeira/posto horário). Seed: 81 e 86 gwei/Wh.
2. **Medidor e cliente**: cliente atual (SC-4).
3. **Leituras**: o owner escolhe índices; o dApp sugere "da última leitura cobrada até a última do mês" em `America/Sao_Paulo`.
4. **Período**: `[timestamp(início), timestamp(fim)]`; as datas dependem do relógio do dispositivo (NTP), validado só contra o futuro.
5. **Consumo**: `energyWh(fim) − energyWh(início)`, inteiro em Wh. O firmware usa `floor` do acumulador em `double`, então cada cobrança perde < 1 Wh, compensado na seguinte (o contador é cumulativo). **Correto e reprodutível.**
6. **Valor**: `consumoWh × tariffWeiPerWh` em wei, sem arredondamento; o overflow é verificado.
7. **Criação**: `BillCreated` com todos os campos.
8. **Apresentação**: dApps mostram wei/ETH e equivalência em R$ pela cotação CoinGecko (informativa, não registrada).
9–10. **Pagamento**: exato, pelo cliente, repassado ao owner na mesma transação; `BillPaid`.
11. **Duplicação**: impedida (sobreposição, pagamento único).

**Suficiência**: para demonstrar "cobrança derivada de leituras auditáveis", a lógica é correta e bem testada. Não modela: tarifa por kWh com tributos (ICMS, PIS/COFINS), bandeiras tarifárias, custo de disponibilidade, multas e juros, leitura estimada, contestação e refaturamento. Isso deve ser dito explicitamente na monografia como recorte.

**Unidades entre camadas**: firmware (mV, mA, mW, Wh inteiros) → Oracle (`bigint`) → contrato (`uint256`, `uint16`) → dApps (`bigint`). Única exceção registrada: `powerFactor` como `number` em `@tcc/types` (cabe com folga). Conversão R$ usa inteiros com 8 casas (`ethBrl.ts`). **Coerente.**

### 8.6 Testes do contrato

| Tipo | Situação |
|---|---|
| Unitários positivos e negativos | Amplos (65 testes em `EnergyRegistry.t.sol`, 2 de cenário em `DemoScenario.t.sol`) |
| Fuzz | 3 (`testFuzz_SetMeterReportInterval…`, `testFuzz_BillOverlapRule`, `testFuzz_BillOverlapRuleThreeBillsAnyOrder`) |
| Invariantes (`invariant_*`) | **Nenhum** |
| Autorização | Coberta (`test_ClientCannotAdministrate`, `test_AdminAndOraclePermissions`, `test_BillingAdministrationRequiresOwner`) |
| Integração contrato–Oracle | Suíte do Oracle com Anvil efêmero |
| Histórico crescente | Indireto (fuzz de cobranças); sem teste de custo vs. tamanho |

**Testes de maior valor a acrescentar**:
- Invariantes com *handler*: (I1) para todo medidor, `readings[i].sequence`, `.timestamp` e `.energyWh` são monotônicos; (I2) a soma de `consumptionWh` das cobranças de um medidor ≤ `lastEnergyWh − energyWh(primeira leitura)`; (I3) nenhum par de cobranças do mesmo medidor se sobrepõe; (I4) `paid ⇒ paidAt > 0` e o saldo do contrato é sempre 0; (I5) com cliente associado, `Meter.firmwareVersion` só muda por `approve`/`enforce`.
- Regressões para SC-1, SC-3, SC-4 (hoje passariam ou não existem).
- Teste de gas em função do número de cobranças (varredura de lacuna com 1, 10, 100 cobranças).

---

## 9. Segurança do ESP32 e do Oracle

### 9.1 ESP32 e firmware

| Tema | Situação | Avaliação |
|---|---|---|
| Hardware | ESP32-WROOM-32 (ESP32-D0WD-V3 rev 3.1, segundo `docs/ota-remoto.md` §9). Suporta Secure Boot V2 e Flash Encryption, ambos **inativos** (eFuses lidos: `ABS_DONE_0/1 = False`, `FLASH_CRYPT_CNT = 0`). Não há elemento seguro | Chaves na NVS em texto claro: extraíveis com acesso físico (Limitação conhecida) |
| Geração da chave Ed25519 | `rweather/Crypto` `Ed25519::generatePrivateKey` → `RNG.rand`, que mistura `esp_random()` (TRNG) e auto-inicializa | **Potencial**: a chave é gerada em `setup()` antes de `connectWiFi()`. A documentação da Espressif indica que `esp_random()` só tem entropia garantida com o rádio ativo ou com `bootloader_random_enable()`. O RNG da biblioteca mistura outras fontes, então o risco é baixo, mas não demonstrado. *Correção*: gerar após Wi-Fi ativo ou chamar `bootloader_random_enable()`; documentar |
| Chave P-256 (mTLS) | mbedTLS `ctr_drbg` + entropia | Mesma observação de momento de geração |
| Provisionamento | Token via serial, prova Ed25519 que cobre token e hash do CSR; certificado emitido offline e colado pelo serial | Bom desenho de bootstrap |
| `sequence` | Reservada e persistida antes do uso; `uint64` | Correto; reinício nunca reutiliza |
| Contador de energia | mWh na NVS a cada 5 min (limitado para preservar a flash) e antes de OTA | Até 5 min perdidos em queda de energia (Limitação conhecida) |
| Texto canônico | Campos `nome=valor` com `version=1`; pareado com o Oracle | Correto. **Não inclui `chainId`/endereço do contrato** (sem separação de domínio): uma leitura assinada é válida em qualquer implantação com o mesmo `meterId`. O anti-replay on-chain cobre o caso normal; em reset de dev com contrato novo e NVS preservada, leituras antigas seriam aceitas. Melhoria P3 |
| TLS | CA fixada; sem `setInsecure()`; `setTimeout` corrigido (`docs/ota-remoto.md` §9) | Correto |
| Erros | Rejeição 4xx descarta o payload e gera outro após 5 min; 5xx reenvia | Correto |
| Exposição de segredos | `secrets.h`, `tls_ca.h`, `tls_ota_ca.h` existem localmente e estão no `.gitignore`; não foram abertos nesta auditoria | Sem exposição em repositório |
| Identificador | `deviceId` fixo em `config.h` (`"ESP32-001"`) e `METER_ID` por compilação | Cada dispositivo exige build próprio; não escala para frota (Melhoria) |
| Bibliotecas | `ArduinoJson@^7.4.2`, `Crypto@^0.4.0` com faixa `^`; `espressif32` sem versão fixa no env principal (fixa em `7.1.3` só no env Secure Boot) | Builds não reprodutíveis bit a bit; isso afeta o SHA-256 publicado. Melhoria P2: fixar versões |

### 9.2 Oracle

| Tema | Situação |
|---|---|
| Origem | mTLS obrigatório (`requestCert`, `rejectUnauthorized`), exatamente um URI SAN válido |
| Validação | Campos obrigatórios, inteiros não negativos como `bigint`, `powerFactor` 0–1000, `deviceId` com padrão único (B6) |
| SAN ↔ `deviceId` ↔ medidor | Conferidos duas vezes (antes e dentro do lock) |
| Enrollment | Token de uso único, só o hash gravado, `timingSafeEqual`, consumido ao fim; CSR verificado com `openssl` (bloqueia o event loop; já registrado) |
| Replay | Delegado ao contrato + reconciliação |
| Assinatura | `node:crypto` Ed25519 sobre SHA-256 do texto canônico |
| Firmware aplicável | Verifica `firmwareVersion ≠ 0`; o contrato decide se está autorizado |
| Carteira | `ORACLE_PRIVATE_KEY` em variável de ambiente (`.env` da VPS); EOA quente |
| Idempotência | Forte: reconciliação por `sequence` + `dataHash`, mapa de pendentes por processo, reenvio se o nó perdeu a tx |
| Nonces | Gerenciados pelo viem por chamada; com o lock por dispositivo, transações de dispositivos diferentes podem ser enviadas em paralelo pela mesma conta. **Potencial** colisão de nonce sob concorrência entre medidores (não observada; a frota é de 1 dispositivo real + seed). Teste recomendado: N leituras simultâneas de medidores diferentes |
| Confirmação | `waitForTransactionReceipt` com timeout; `provisionDevice` sem timeout explícito (registrado) |
| Falhas de RPC | 502 transitório; 504 em timeout |
| Logs | Mensagens públicas fixas (B5); detalhes só no log do servidor |
| Concorrência | Uma instância pressuposta (lock em memória) |
| `/device-config` | Não verifica `active` do medidor: um medidor desativado ainda recebe alvo e registra versão em execução. Baixo impacto; documentar ou bloquear |

### 9.3 Achado SC-6 / OR-1 — Assinatura do dispositivo não é auditável on-chain (Confirmado; gravidade Média para a tese)

O contrato recebe os campos e o `dataHash = keccak256(abi.encode(...))`, mas **não a assinatura Ed25519**. O `dataHash` prova apenas que os campos não foram alterados *depois* de chegar ao contrato; quem o calcula é o próprio Oracle. Consequência: um auditor externo, só com a chain, **não consegue verificar** que uma leitura foi produzida pelo dispositivo cuja chave está registrada; precisa confiar no Oracle. Isso enfraquece diretamente o objetivo de "registro auditável", porque transforma o Oracle em ponto central de confiança para a autenticidade de cada leitura.

- *Correção mínima*: incluir `bytes signature` (64 bytes) em `recordReading` e emiti-la em `ReadingRecorded` (sem armazená-la em storage). Como `deviceId`, `meterId` e todos os campos do texto canônico já estão na chain, qualquer pessoa pode reconstruir o texto canônico, aplicar SHA-256 e verificar Ed25519 contra `Meter.publicKey` fora da cadeia. Verificar Ed25519 on-chain não é necessário (não há pré-compilado na EVM, e seria caro).
- *Gas estimado*: +64 bytes de calldata (até ~1 mil gas) + ~512 gas de dados de log + overhead de memória; ordem de 2 a 4 mil gas por leitura (estimativa, não medida), cerca de 1–2% de `recordReading`.
- *Valor acadêmico*: alto. Permite escrever na monografia um procedimento de auditoria independente e um script verificador como artefato.

### 9.4 O problema fundamental do Oracle

O desenho separa bem as camadas: o firmware mede e assina, o Oracle valida e publica, o contrato impõe estado. O Oracle, porém, concentra hoje: verificação da assinatura (não reverificável, §9.3), entrega do hash de firmware (§7.2), e escrita de todas as leituras. Com a correção de §9.3 e a assinatura do binário OTA (§7.2), o Oracle deixaria de ser confiável para **autenticidade** e passaria a ser confiável apenas para **disponibilidade** (pode atrasar ou omitir leituras, o que é detectável por lacunas de `sequence`). Essa é provavelmente a melhoria de maior retorno científico do trabalho.

---

## 10. Medição física, precisão e validação experimental

### 10.1 Cadeia de medição implementada

| Grandeza | Implementação | Avaliação |
|---|---|---|
| Amostragem | 4 kHz, 4000 pares (1 s ≈ 60 ciclos de 60 Hz), a cada 10 s; leituras V e I **sequenciais** com `analogRead` | Janela de número inteiro de ciclos (bom para RMS). A leitura sequencial cria defasagem igual ao tempo de um `analogRead` (dezenas de µs; deve ser medido), equivalente a frações de grau a 60 Hz |
| Offset | Média da janela subtraída (`calculateRms`) | Correto para sinal AC com polarização DC |
| Vrms, Irms | √(média dos quadrados) × fator | Correto |
| Potência ativa | média de v·i instantâneos × fatores | **Fisicamente correta** (não usa V×I), desde que V e I estejam alinhados no tempo e em fase. Os transformadores dos módulos introduzem deslocamento de fase que não é compensado; isso afeta P e FP em cargas indutivas/capacitivas |
| Potência aparente, FP | S = Vrms·Irms; FP = P/S, truncado em [0,1] | FP não distingue indutivo de capacitivo; truncamento esconde inversão de polaridade do TC |
| Potência negativa | `toUnsigned` e `addEnergy` descartam valores ≤ 0 | TC invertido → energia zero, silenciosamente. Também impede medição bidirecional (geração distribuída) |
| Energia | Σ P × Δt, com P da janela de 1 s aplicada aos 10 s seguintes | Amostra 10% do tempo. Para cargas cíclicas (geladeira, micro-ondas com controle por ciclos) o erro pode ser grande. **Hipótese a medir** |
| Calibração | Ganho único por canal; sem offset residual, sem compensação de fase, sem linearização | Insuficiente para faixa ampla de corrente |
| ADC | 12 bits, atenuação 11 dB, `analogRead` (valor bruto) | O ADC do ESP32 tem não linearidade conhecida, especialmente perto dos extremos da escala com atenuação máxima (documentação da Espressif); não há correção (`esp_adc_cal`/`analogReadMilliVolts`) |
| Baixa carga | Sem limiar de partida/marcha em vazio; ruído gera Irms > 0 e P ≠ 0 | O ruído descorrelacionado tende a se anular em P, mas Irms e FP ficam enviesados. Deve ser medido |
| Clipping | Detectado só no `SENSOR_TEST` | Em `REAL`, saturação não é sinalizada |
| Unidades | Inteiros mV, mA, mW, Wh após arredondamento | Coerente com o contrato |

### 10.2 Consistência entre grandezas transmitidas

O payload contém V, I, P e FP **da última janela de 1 s** antes do envio, e `energyWh` cumulativo. Com envio diário, V/I/P/FP descrevem um instante, não o período. Isso deve estar claro nos dApps e na monografia: o que é auditável para faturamento é só `energyWh`.

### 10.3 Protocolo experimental proposto

**Segurança primeiro.** Ensaios com tensão de rede só com bancada montada e inspecionada por profissional habilitado, em quadro com DR (dispositivo diferencial residual) e disjuntor dedicados, invólucro isolante, sensores de tensão já encapsulados em módulo, ESP32 alimentado por fonte isolada e conexão USB ao computador apenas por isolador USB ou com o circuito de potência desligado. O ZMCT103C é um TC de janela: o condutor passa pelo núcleo e não há conexão galvânica, o que reduz o risco. Nunca ligar a rede diretamente às entradas da ESP32. Para a fase de calibração, priorizar um laboratório da instituição com supervisão.

**Referência.** Um medidor de energia de bancada ou analisador de qualidade de energia com certificado de calibração rastreável (RBC/Inmetro) e classe de exatidão conhecida, melhor que a esperada do protótipo. Alternativa mínima: multímetro True RMS calibrado + carga resistiva conhecida, só para V, I e P em FP ≈ 1. Registrar marca, modelo, número de série, certificado e incerteza da referência.

**Etapas.**

1. **Caracterização sem carga** (30 min): Irms e P de fundo; definir limiar de partida.
2. **Calibração de ganho** com carga resistiva (ex.: aquecedor ou lâmpadas incandescentes): 3 níveis de corrente; ajuste por mínimos quadrados; registrar os fatores e a data.
3. **Validação** (dados não usados na calibração):
   - Cargas: resistiva pura; indutiva (motor/ventilador); eletrônica com retificador (fonte chaveada, LED); mista.
   - Níveis: ~5%, 20%, 50%, 100% da corrente máxima prevista para o ZMCT103C no circuito.
   - Por ponto: 10 repetições de 5 min; comparar Vrms, Irms, P, FP e energia acumulada.
4. **Métricas**: erro relativo por ponto, MAE, RMSE, erro máximo; média e desvio-padrão das repetições; incerteza combinada tipo A (repetições) e tipo B (referência, resolução do ADC) segundo o GUM. Relatar com intervalo de confiança.
5. **Ensaio de energia de longa duração** (≥ 24 h, carga cíclica real, ex.: geladeira) comparando energia acumulada com a referência. Isso testa a hipótese de amostragem de 10%.
6. **Robustez**: interrupção de energia durante a medição (perda máxima esperada ≤ 5 min de energia); reinício; OTA durante carga; perda de Wi-Fi por 1 h (o contador cumulativo deve preservar a energia).
7. **Polaridade**: inverter o TC e registrar o comportamento (hoje: energia zero).

**Critério de afirmação.** Antes de declarar "precisão suficiente para X", fixar X: monitoramento informativo (ex.: erro de energia ≤ 5% em cargas típicas) é defensável com o protocolo acima; faturamento exige classe de exatidão regulamentada e aprovação de modelo (§14.2), o que está fora do alcance do protótipo. Sem esses ensaios, a monografia deve afirmar apenas que a cadeia de processamento está implementada e testada com sinais sintéticos.

---

## 11. Consumo de GAS e sustentabilidade

### 11.1 Medições disponíveis

Fonte: `forge test --gas-report`, Foundry 1.8.5, otimizador 200 runs, executado em 2026-10-22. Os valores são **gas de execução nos cenários dos testes** (mistura de slots frios e quentes, inclusive reverts), não uma medição controlada por cenário.

| Função | Mín | Média | Mediana | Máx | Chamadas |
|---|---:|---:|---:|---:|---:|
| Implantação | | 3.450.299 | | | tamanho 15.720 bytes |
| `recordReading` | 25.423 | 253.866 | 244.608 | 354.536 | 3.871 |
| `createBill` | 22.590 | 296.462 | 402.440 | 453.728 | 1.469 |
| `payBill` | 25.899 | 85.151 | 86.695 | 86.695 | 114 |
| `registerMeter` | 22.040 | 172.277 | 175.571 | 175.643 | 92 |
| `registerFirmware` | 22.940 | 184.201 | 182.625 | 227.844 | 104 |
| `proposeMeterFirmware` | 21.860 | 87.585 | 86.328 | 106.289 | 36 |
| `approveMeterFirmware` | 26.073 | 42.165 | 43.106 | 59.006 | 9 |
| `setMeterCustomer` | 21.883 | 52.263 | 52.485 | 59.670 | 585 |
| `setTariff` | 21.614 | 44.275 | 44.799 | 44.799 | 556 |
| `reportRunningFirmware` | 23.883 | 32.828 | 29.350 | 54.140 | 6 |
| `provisionDevice` | 24.059 | 42.343 | 31.623 | 78.865 | 8 |

Os mínimos correspondem a reverts. O máximo de `recordReading` corresponde à primeira leitura do medidor (slots frios em `Meter.last*`). O máximo de `createBill` inclui o laço de lacunas dos testes de fuzz.

### 11.2 Onde está o custo

- **`recordReading`**: o `Reading` ocupa 9 slots de storage, porque `powerFactor` (`uint16`) fica entre `energyWh` e `sequence` (`uint256`) e `tamperDetected` (`bool`) entre `sequence` e `dataHash`; nenhum dos dois é empacotado. Cada slot novo custa ~22,1 mil gas; os 9 slots respondem por ~200 mil gas. Somam-se 3 SSTOREs em `Meter` e dois eventos.
- **`createBill`**: `Bill` com 14 campos (~13 slots, `paid` não empacotado), `billedReadingPeriods` (redundante, §8.3), dois `push` em arrays de índices e `billedUntilReadingIndex`.

### 11.3 Escala e frequência

Com o desenho atual (1 transação por medidor por dia), a ordem de grandeza por medidor e por ano é: 365 × ~245 mil ≈ 9 × 10⁷ gas de leituras + 12 × ~300–400 mil ≈ 4–5 × 10⁶ gas de cobranças + 12 × ~87 mil ≈ 10⁶ gas de pagamentos (aritmética sobre as medianas acima, não medição). O custo cresce **linearmente com o número de medidores e de leituras**, sem termos superlineares on-chain (nenhum laço sobre leituras). O que cresce superlinearmente é fora da cadeia: os dApps leem cada leitura com uma chamada `getReading(i)` (`apps/*/src/blockchain/registry.ts`) e varrem eventos desde o bloco 0. Em um ano, um medidor gera 365 chamadas por carregamento de página.

No Anvil, o gas não tem custo monetário real (ETH de desenvolvimento). Em rede pública, o custo = gas × preço do gas × cotação, e qualquer número dependeria da rede escolhida (L1 ou L2), da época e do câmbio. **Não há base para afirmar um custo monetário**; a monografia deve apresentar gas e uma metodologia.

**Metodologia proposta**: (1) testes Foundry dedicados com `vm.snapshotGas`/`gasleft()` medindo separadamente primeira leitura, leitura N, cobrança comum, cobrança com lacuna e K cobranças, pagamento; (2) tabela gas × N medidores × frequência (1/dia, 1/h, 1/15 min); (3) conversão para custo usando faixas de preço de gas e cotação de uma data, explicitando a fonte; (4) separar custo de implantação, transações recorrentes, e RPC/infraestrutura (VPS, domínio, túnel).

### 11.4 Otimizações

| Otimização | Ganho estimado por operação | Custo de clareza | Recomendação |
|---|---|---|---|
| Reordenar `Reading` (`powerFactor` + `tamperDetected` juntos) | ~1 slot (~20 mil) por leitura | Nenhum | **Sim**, na próxima reimplantação |
| Não armazenar `dataHash` (recalculável; está no evento) | ~1 slot (~20 mil) por leitura | Baixo | Opcional |
| Remover `billedReadingPeriods` | ~22 mil por cobrança | Nenhum (simplifica) | **Sim** |
| Tipos menores (`uint64` timestamp/sequence, `uint128` energia) para empacotar | Até ~4 slots por leitura | Médio (conversões) | Só com justificativa numérica na monografia |
| Guardar V/I/P/FP só em evento, manter `energyWh`/`timestamp` em storage | ~3 slots por leitura | Médio; consultas dependem de logs | Avaliar; o faturamento on-chain só precisa de `energyWh` e `timestamp` |
| Reduzir frequência | Linear | Nenhum | Já feito (24 h) |
| Multicall/índice de eventos nos dApps | Fora da cadeia | Baixo | **Sim**, se o histórico crescer |

Não se recomenda mover validações para fora do contrato nem remover campos que sustentam as regras.

---

## 12. Infraestrutura e operação

| Tema | Situação | Avaliação |
|---|---|---|
| Composição | Anvil, contracts-init, certs-init, Oracle, OTA, Client, Distributor, RPC Gateway, cloudflared, todos na rede Docker `tcc` | Adequado para demo |
| Portas públicas (VPS) | Oracle 3001/3002 e OTA 3443 em `0.0.0.0`; dApps e Gateway via Cloudflare Tunnel; Anvil sem porta pública | Coerente com o desenho. **2026-10-23:** dApps e Gateway saem pelo Caddy (80/443); o Tunnel é opcional (profile `tunnel`) |
| **Isolamento do Anvil** | O Oracle (exposto à internet) está na mesma rede que `anvil:8545`. O Anvil aceita todos os métodos, inclusive `anvil_*`/`evm_*`, e mantém desbloqueada a conta #0 do `ANVIL_MNEMONIC`, que é o owner (`vps-decide.sh` usa `eth_accounts[0]` como owner esperado) | **Potencial, alto impacto**: uma execução remota de código no Oracle ou no OTA dá controle total da chain (reescrever storage, enviar transações como owner). *Correção para piloto*: rede interna separada só Gateway/Oracle↔Anvil com proxy de allowlist também para o Oracle; owner em carteira externa, não em conta desbloqueada do nó |
| Persistência | `--state /state/anvil.json --state-interval 30` | **Potencial**: queda abrupta perde até 30 s de transações já confirmadas aos clientes (leituras, cobranças, **pagamentos**). Após recarregar, o Oracle aceita novas sequências e o histórico fica com lacuna; um pagamento confirmado na carteira pode desaparecer do contrato. Mitigar com backup externo do estado e registro off-chain de recibos para conciliação |
| Backup/recuperação | Não identificado | Lacuna operacional |
| Monitoramento | Healthchecks Docker; sem métricas/alertas | Suficiente para demo |
| Certificados | Gerados por `gen-certs.sh`; CA de dev; sem CRL; sem renovação automática | Documentado; Limitação |
| CA privada | `services/ota/certs/ca.key` existe localmente (ignorado pelo Git) junto do certificado do servidor | Na VPS, a CA que assina certificados de cliente/servidor não deve residir no host público. Conteúdo não lido |
| Segredos | `.env`, `vps.env`, chaves, `secrets.h` ignorados; CI verifica | Bom |
| RPC Gateway | Allowlist correta, limites de corpo e lote, CORS por origem; sem autenticação nem rate limit (documentado; **limite por IP de 1200 chamadas/min desde 2026-10-22**); `eth_getLogs` sem limite de intervalo de blocos | Risco de DoS; aceitável na demo |
| Imagens | `cloudflared:${CLOUDFLARED_VERSION:-latest}` | Fixar versão (reprodutibilidade) |
| Deploy | CI → deploy em push para `main`; contrato nunca reimplantado automaticamente | Bom; mudança de ABI exige migração manual |
| Gestão de chaves | Owner = conta do nó; Oracle = env | Sem *multisig*, sem rotação, sem HSM |

**Distinção**: a maior parte dos itens acima é limitação natural de um ambiente de demonstração. Os únicos que merecem tratamento antes da defesa, por afetarem a narrativa, são o isolamento Oracle↔Anvil (pelo menos documentar) e a persistência com intervalo de 30 s (documentar a perda possível).

---

## 13. Aplicabilidade e limites do projeto

1. **Problema concreto resolvido**: tornar cada leitura atribuível a um dispositivo identificado, impedir replay e regressão de contador, e tornar firmware autorizado, decisões de atualização, tarifas e cobranças rastreáveis em um registro comum às partes.
2. **Reduzido, não eliminado**: o *Oracle Problem*. A medição física e a integridade do dispositivo continuam dependentes de hardware não protegido e de calibração inexistente.
3. **Demonstrável hoje**: enrollment, leitura assinada e idempotente, rejeições on-chain, OTA com hash on-chain e rollback em bancada, consentimento (com as ressalvas de §8.2), cobrança e pagamento em ETH, dApps.
4. **Hipóteses**: precisão; adequação da amostragem de 10%; robustez a longo prazo; custo em rede real.
5. **Blockchain justificada?** Parcialmente. Ela é justificada quando partes que não confiam entre si (cliente e distribuidora) precisam de um registro que nenhuma delas edite sozinha. **No Anvil controlado pela distribuidora, essa premissa não vale**: o mesmo operador controla a chain e o owner. A monografia deve apresentar a chain como **modelo** de registro compartilhado e discutir que a garantia só existe com uma rede que o operador não controle sozinho (rede pública, L2, ou consórcio com regulador/terceiro).
6. **Exige validação on-chain**: monotonicidade, vínculo de identidade, firmware autorizado, consentimento, regras de cobrança e pagamento.
7. **Melhor fora da cadeia**: binários de firmware, séries de alta resolução, verificação Ed25519 (com a assinatura publicada em evento), cotação, consultas e agregações.
8. **Separação ESP32 → Oracle → contrato**: correta e bem implementada. A melhoria é tornar a autenticidade verificável sem confiar no Oracle (§9.3).
9. **Confiança excessiva no Oracle**: hoje sim, para autenticidade e OTA; corrigível com §9.3 e §7.2.
10. **Componentes desnecessários**: nenhum claramente desnecessário. `deviceIdentity` (on-chain) tem papel pouco explicado; `billedReadingPeriods` é redundante.
11. **Modelo de faturamento**: adequado como demonstração (cobrança por diferença de contador cumulativo é o modelo usual de leitura). Inadequado como fatura real (tributos, bandeiras, moeda, contestação).
12. **Contribuição científica**: a integração em si é engenharia. A contribuição pode ser posicionada como (a) um **desenho de governança de firmware com consentimento on-chain** e exceção de segurança com aviso, analisado criticamente (incluindo as falhas desta auditoria), e (b) uma **análise de quais garantias cada camada oferece** no problema do Oracle para medição de energia, com evidência experimental. Ineditismo exige revisão bibliográfica sistemática; não foi feita aqui.
13. **Comparação com trabalhos similares**: construir uma tabela de critérios (identidade do dispositivo, assinatura por leitura, verificação on-chain ou off-chain, OTA, consentimento, avaliação de precisão, rede usada, custo medido) e preencher com trabalhos de *blockchain-based smart metering* e *IoT firmware update with blockchain* encontrados em bases como IEEE Xplore, ACM DL e Scopus.
14. **O que falta para evidência experimental**: §10.3 e §19.
15. **Delimitação do que afirmar**: ver §20.

### 13.1 Objetivos específicos × implementação

| # | Objetivo | Estado documentado | Estado verificado nesta auditoria |
|---|---|---|---|
| 1 | Aquisição V/I | Parcial | Parcial (código, sem transmissão real) |
| 2 | Processamento | Implementado | Implementado; validado só com sinais sintéticos |
| 3 | Calibração | Pendente | Pendente |
| 4 | OTA | Implementado | Implementado; bancada documentada; ressalvas SC-1, OTA-2 |
| 5 | Integridade do firmware | Parcial | Parcial (hash on-chain; sem assinatura nem Secure Boot) |
| 6 | Rollback e anti-rollback | Implementado | Implementado (NVS, não eFuse) |
| 7 | Identidade por dispositivo | Implementado | Implementado |
| 8 | Smart Contract | Implementado | Implementado; SC-1 a SC-5 |
| 9 | Testes Foundry | Implementado | 67/67 passando (77/77 em 2026-10-23); sem invariantes |
| 10 | Oracle | Implementado | Implementado |
| 11 | Hashes on-chain | Implementado | Implementado; assinatura do dispositivo ausente da chain |
| 12 | Tamper | Parcial | Simulado |
| 13 | Avaliação | Em andamento | Falta o protocolo experimental |

### 13.2 Cenários de utilização

| Cenário | Técnico | Regulatório | Operacional |
|---|---|---|---|
| **Protótipo em laboratório** | Atual é suficiente | Segurança elétrica do ensaio; LGPD só se houver dados de pessoas | Um operador |
| **Monitoramento residencial experimental** (paralelo ao medidor oficial, sem cobrar) | Calibração; instalação segura por profissional | NR-10/NBR 5410 na instalação; LGPD com consentimento informado dos moradores; deixar claro que não substitui o medidor da distribuidora | Suporte, retirada de dados |
| **Piloto com distribuidora** | Assinatura OTA, isolamento da chain, assinatura on-chain, correções SC-1/3/4/5, rede não controlada só pela distribuidora | Acordo com a distribuidora; a distribuidora responde pela medição regulada; REN 964 se aplica à distribuidora; LGPD com controlador definido | Monitoramento, backup, resposta a incidentes |
| **Uso comercial/faturamento oficial** | Medidor com aprovação de modelo Inmetro, verificação inicial; integração aos sistemas regulados; fatura em reais | REN 1.000/2021, PRODIST Módulo 5, RTM Inmetro, CDC, LGPD, eventualmente regulação de ativos virtuais | Operação 24×7, auditoria, processo de contestação |

Funções de cobrança e pagamento funcionando no contrato **não** tornam a solução apta a faturamento comercial.

---

## 14. Análise jurídica e regulatória brasileira

> **Ressalva**: análise técnica e informativa, feita por leitura de fontes públicas consultadas em 2026-10-22. Não substitui parecer jurídico nem avaliação formal de engenharia, metrologia ou segurança elétrica. Onde a fonte oficial não foi acessível, o status está marcado como **pendente de confirmação**. Números de artigos só são citados quando foram conferidos; nos demais casos, a referência é ao ato como um todo.

### 14.1 Setor elétrico

| Norma | Órgão | Status | Relação com o projeto |
|---|---|---|---|
| **Lei nº 9.427/1996** | Congresso; atribui competência à ANEEL | Vigente | A ANEEL regula e fiscaliza a distribuição; regras de medição e faturamento ao consumidor são definidas por ela, não pelo prestador |
| **Lei nº 8.987/1995** | Congresso | Vigente | Regime de concessão: a distribuidora presta serviço público e responde por ele (serviço adequado, direitos dos usuários). Um terceiro não fatura o fornecimento de energia da concessionária |
| **REN ANEEL nº 1.000/2021** | ANEEL | Vigente (com alterações; consultar versão consolidada) | Regras de prestação do serviço de distribuição: medição, leitura, faturamento, direitos e deveres. Define que a medição para faturamento é responsabilidade da distribuidora, com equipamento por ela instalado e mantido. *Artigos específicos não foram conferidos nesta auditoria* |
| **REN ANEEL nº 956/2021 (PRODIST)** | ANEEL | Vigente desde 01/01/2022, segundo a página oficial do PRODIST | Módulo 5 (Sistemas de Medição e Procedimentos de Leitura) define requisitos dos sistemas de medição. A versão vigente do Módulo 5 não pôde ser confirmada na página consultada (a lista de módulos não carregou) |
| **Consulta Pública ANEEL nº 1/2026** (medição inteligente, Grupo B) | ANEEL | **Proposta em discussão, não vigente.** 1ª fase: 29/01 a 16/03/2026; 2ª fase aberta em 30/06/2026 (notícia oficial publicada em 03/07/2026), com fim em 14/08/2026 segundo fontes setoriais. Decisão prevista para o 2º semestre de 2026 pela Agenda Regulatória. **Não foi encontrado ato definitivo publicado** até a data da consulta | A minuta, segundo fontes setoriais, define o sistema de medição inteligente como medidor + interface com o consumidor + comunicação + gestão de dados, com requisitos de segurança cibernética, interoperabilidade e disponibilização de dados ao consumidor, alterando o PRODIST e a REN 1.000. É a referência mais próxima do tema do TCC e deve ser citada como **proposta** |
| **Portaria MME nº 126/2026** | MME | Citada por fontes setoriais como determinação de instalação de medidores inteligentes em 2% das unidades por ano | **Pendente de confirmação** no texto oficial |

**Conclusão**: o protótipo não pode ser medidor de faturamento por iniciativa do autor; a obrigação de medir e faturar é da distribuidora. Como monitor paralelo, não conflita com essas normas.

### 14.2 Metrologia legal

| Norma | Status | Aplicabilidade |
|---|---|---|
| **Lei nº 9.933/1999** | Vigente | Competência do Inmetro/Conmetro para regulamentação metrológica e fiscalização. A Resolução Conmetro nº 08/2016 atribui ao Inmetro definir quais instrumentos têm regulamentação particularizada (página oficial do Inmetro) |
| **Portaria Inmetro nº 221/2022** (23/05/2022, DOU 30/05/2022) | Indicada por fontes secundárias e por portarias de aprovação de modelo de 2025 como o RTM consolidado para "sistemas de medição ou medidores de energia elétrica ativa e/ou reativa, eletrônicos, monofásicos e polifásicos e sistemas de iluminação pública", com Anexo A (RTM) e Anexo B (requisitos de segurança de software e hardware). Houve alteração posterior de prazo para iluminação pública. **Texto consolidado oficial não confirmado nesta auditoria** | **É a categoria do protótipo** (medidor eletrônico). Exige aprovação de modelo, verificação inicial e requisitos de exatidão e de segurança de software. O protótipo não atende |
| **Portaria Inmetro nº 493/2021** | RTM para medidores **de indução** (eletromecânicos), classes 1 e 2 | **Não aplicável** ao protótipo (não é de indução). O enunciado da tarefa já alertava para isso |
| **Portaria Inmetro nº 657/2025** (declaração de conformidade no lugar da verificação inicial) | Fonte secundária indica suspensão pela Portaria nº 713/2025; **não confirmado** | Pendente de confirmação |
| Documentos Inmetro na página de medidores (ex.: NIT-Segel-029, verificação inicial e após reparo de medidores eletrônicos; NIT-Sinst-019, análise de software; NIT-Segel-042/044, ensaios de desempenho e compatibilidade eletromagnética) | Listados na página oficial | Indicam o tipo de evidência exigida: ensaios de exatidão, EMC, análise de software e lacração |
| Normas técnicas IEC 62052-11, IEC 62053-21/-22/-23 (requisitos e classes de exatidão de medidores estáticos) e IEC 62056 (DLMS/COSEM); equivalentes ABNT | Normas pagas, não consultadas | Referência de projeto para um medidor real; não citar requisitos sem acesso ao texto |

**O protótipo poderia substituir legalmente um medidor de faturamento?** Não. Mesmo que atingisse exatidão adequada, faltariam aprovação de modelo, verificação inicial, lacração e conformidade com os requisitos de software do Anexo B, além da integração regulatória da §14.1. Para afirmar o contrário seria necessário confirmar o texto vigente da Portaria 221/2022 e de eventuais alterações.

**Ponto de interesse acadêmico**: o Anexo B (requisitos de segurança de software e hardware) é a referência normativa mais próxima dos temas OTA, integridade do software e separação de partes legalmente relevantes. Vale ler o texto oficial e comparar com o desenho do TCC, sem afirmar conformidade.

### 14.3 Segurança cibernética do setor elétrico

**REN ANEEL nº 964/2021**: aprovada em 14/12/2021, vigente desde 01/07/2022 (fontes secundárias); dirigida a concessionárias, permissionárias e autorizadas de energia elétrica, ONS e CCEE. Exige política de segurança cibernética, avaliação de maturidade e notificação de incidentes relevantes. Não foi encontrada alteração posterior; **confirmar na página oficial da ANEEL**.

| Sujeito | Aplica-se? |
|---|---|
| Estudante com protótipo acadêmico | Não (não é agente regulado) |
| Piloto com distribuidora | A obrigação é **da distribuidora**; o projeto teria de se adequar à política dela |
| Organização que opere medição regulada | Sim, se for agente abrangido |

### 14.4 Proteção de dados e privacidade

| Norma | Ponto | Relação com o projeto |
|---|---|---|
| **LGPD (Lei nº 13.709/2018)** | Dado pessoal = informação relacionada a pessoa natural identificada ou identificável (art. 5º, I). Princípios (art. 6º): finalidade, necessidade, transparência, segurança. Bases legais (art. 7º). Direitos do titular (art. 18), incluindo correção e eliminação. Segurança (art. 46) e comunicação de incidentes (art. 48) | Histórico de consumo associado a medidor e a carteira de um morador é **dado pessoal** (identificável). Não é dado **sensível** pela definição do art. 5º, II, mas pode revelar hábitos (presença, rotina) e por isso merece cuidado reforçado |
| Exceção acadêmica (art. 4º, II, "b") | A LGPD não se aplica ao tratamento realizado para fins exclusivamente acadêmicos, **aplicando-se a esta hipótese os arts. 7º e 11** | A exceção é parcial: ainda exige base legal. Na prática: consentimento livre e informado dos moradores, uso restrito à pesquisa, minimização. Não dispensa o cuidado com a publicação |
| Blockchain imutável | Direitos de correção e eliminação (art. 18) são difíceis de cumprir em registro imutável | Pseudônimos (`deviceId`, endereço de carteira) **não são anônimos**: quem souber a associação reidentifica, e a VPS publica os dApps. Recomendação: não colocar dados de pessoas reais no Anvil público; para piloto, registrar on-chain só compromissos (hashes com sal) e manter séries detalhadas fora da cadeia com política de retenção. Um hash sem sal de dado previsível não protege |
| **Regulamentos da ANPD** | Resolução CD/ANPD nº 2/2022 (agentes de pequeno porte), nº 15/2024 (comunicação de incidente), nº 18/2024 (encarregado) | Relevantes para um piloto com controlador definido. Para o TCC, servem de boa prática |
| **Marco Civil da Internet (Lei nº 12.965/2014)** | Guarda de registros de acesso a aplicações por provedor constituído como pessoa jurídica que exerce a atividade com fins econômicos | O protótipo de estudante não se enquadra; os logs da VPS (IPs dos ESP32 e dos usuários do túnel) são dados pessoais sob a LGPD |
| Terceiros | O dApp consulta a CoinGecko a partir do navegador | O IP do usuário vai a um terceiro. Informar na política de privacidade do protótipo |

### 14.5 Defesa do consumidor e faturamento

**CDC (Lei nº 8.078/1990)**: direitos à informação clara (art. 6º, III), responsabilidade do fornecedor por defeitos do serviço (art. 14), serviços públicos adequados e contínuos (art. 22), repetição em dobro do indébito cobrado sem engano justificável (art. 42, parágrafo único).

| Requisito | Situação no protótipo | Lacuna para uso real |
|---|---|---|
| Informação clara de consumo e tarifa | dApp mostra consumo, tarifa em wei e equivalência em R$ informativa | Moeda de curso legal, tributos, discriminação da fatura |
| Correção de cobrança | Só antes do pagamento: `cancelBill` + nova cobrança (SC-5 parcial) | Estorno/correção de cobrança paga, com trilha |
| Contestação | Inexistente | Processo e prazo |
| Cobrança do titular correto | **Falha SC-4** | Vincular cobrança ao período do titular |
| Comprovante | Hash da transação e evento `BillPaid` | Aceitável como evidência técnica; não é documento fiscal |
| Responsabilidade por falha de software | — | Plano de incidentes, testes, auditoria |

A "cobrança" do protótipo é uma **demonstração de regra de negócio**, não uma fatura. A interface deve deixar isso evidente.

### 14.6 Pagamentos com ETH e ativos virtuais

**Modelo efetivo verificado**: o cliente paga com carteira autocustodiada diretamente ao contrato, que repassa o valor ao `owner` na mesma transação (`payBill`). Não há custódia pelo projeto, nem conversão, nem intermediação. Na demo, o ETH é de uma chain local sem valor.

| Norma | Status | Relação |
|---|---|---|
| **Lei nº 14.478/2022** | Vigente | Define prestadora de serviços de ativos virtuais (PSAV) como pessoa jurídica que executa, em nome de terceiros, serviços como troca, transferência, custódia e intermediação |
| **Decreto nº 11.563/2023** | Vigente | Atribui ao Banco Central a regulação e autorização das PSAVs |
| **Resoluções BCB nº 519, 520 e 521/2025** (publicadas em 10/11/2025) | Vigência a partir de 02/02/2026, segundo fontes secundárias (escritórios de advocacia); **confirmar no site do BCB** | 519: autorização; 520: constituição e funcionamento das PSAVs (intermediárias, custodiantes, corretoras); 521: operações com ativos virtuais no mercado de câmbio |

**Análise**: um contrato que recebe pagamento de uma carteira autocustodiada e repassa ao credor **não parece**, por si só, caracterizar a atividade de PSAV do projeto, porque não há execução de serviço em nome de terceiros nem custódia. Isso, porém, depende de enquadramento jurídico que esta análise não pode concluir. Para uso comercial, as questões que exigiriam parecer especializado são: (a) se a distribuidora pode receber tarifa de serviço público em ativo virtual (a fatura e a tarifa são em reais; a quitação em ETH envolveria conversão e risco cambial); (b) se haveria intermediário que se enquadre como PSAV; (c) tratamento contábil e tributário; (d) obrigações de prevenção à lavagem de dinheiro do recebedor. A volatilidade, a necessidade de taxa de câmbio de referência registrada e o comprovante em reais tornam o modelo inadequado para fatura real sem um mecanismo de conversão regulado. No TCC, apresentar ETH como **meio de demonstração de liquidação programável**.

### 14.7 Segurança elétrica e instalação

| Norma | Status | Escopo |
|---|---|---|
| **NR-10** (MTE) | Texto vigente: o atual (redação da Portaria MTE nº 598/2004). A revisão aprovada pela **Portaria MTE nº 737/2026** (DOU 01/06/2026) entra em vigor em **01/06/2027**, segundo fontes secundárias; o link fornecido no enunciado (`nr-10-atualizada-2026-1.pdf`) retornou 404 na consulta | Segurança de **trabalhadores** em instalações e serviços com eletricidade (capacitação, habilitação, procedimentos). Não certifica produto |
| **ABNT NBR 5410** (instalações elétricas de baixa tensão) | Norma técnica paga; edição não confirmada | Referência para instalação segura (proteção, DR, aterramento) de uma montagem residencial |

**Cuidados por cenário**: no laboratório, bancada isolada, DR e supervisão; na residência, instalação apenas por profissional habilitado, sem intervenção no padrão de entrada da distribuidora (lacres, medidor oficial); em uso comercial, além disso, certificação de produto (segurança elétrica e compatibilidade eletromagnética) e o RTM do Inmetro. O próprio NR-10 não aprova o medidor.

### 14.8 Matriz de conformidade

| Norma ou requisito | Cenário | Situação do projeto | Lacuna | Próxima ação | Classificação |
|---|---|---|---|---|---|
| LGPD — base legal e transparência (arts. 4º II b, 7º, 11) | Monitoramento com moradores reais | Sem termo de consentimento; dados em chain pública (VPS) | Consentimento, minimização, publicação | Termo de consentimento; usar dados simulados na VPS pública | Aplicável ao protótipo atual (se houver dados reais) |
| LGPD — direitos e imutabilidade (art. 18) | Piloto | Dados detalhados on-chain | Correção/eliminação impossíveis | Dados detalhados fora da cadeia; on-chain só compromissos com sal | Necessário antes de um piloto |
| LGPD — segurança e incidentes (arts. 46, 48; Res. ANPD 15/2024) | Piloto | Sem plano de incidentes | Plano e registro | Definir controlador, encarregado, plano | Necessário antes de um piloto |
| NR-10 | Ensaios com rede elétrica | Não aplicável ao código; aplicável a quem executa o ensaio | Procedimento de bancada | Supervisão de profissional habilitado | Aplicável ao protótipo atual (ensaios) |
| NBR 5410 | Instalação residencial | — | Projeto de instalação | Instalação por profissional | Potencialmente aplicável, dependendo do uso |
| Portaria Inmetro 221/2022 (RTM medidores eletrônicos) | Faturamento | Não atende | Aprovação de modelo, verificação inicial, Anexo B | Somente com fabricante e laboratório | Necessário para utilização comercial/faturamento oficial; texto vigente pendente de confirmação |
| Portaria Inmetro 493/2021 | — | — | — | — | Não aplicável (medidor de indução) |
| REN 1.000/2021 e PRODIST Módulo 5 | Faturamento | Fora do papel do projeto | Integração ao processo regulado | Só com distribuidora | Necessário para utilização comercial/faturamento oficial |
| CP ANEEL 1/2026 | Medição inteligente | Referência temática | — | Acompanhar a decisão | Pendente de confirmação regulatória (proposta) |
| REN ANEEL 964/2021 | Agente regulado | — | — | Seguir política da distribuidora num piloto | Não aplicável ao estudante; aplicável à distribuidora em piloto |
| CDC (arts. 6º III, 14, 22, 42) | Cobrança de consumidor | Sem correção/contestação; SC-4 | Processo de contestação e correção | Corrigir SC-4/SC-5; rótulo "demonstração" | Necessário antes de um piloto que cobre algo |
| Lei 14.478/2022, Dec. 11.563/2023, Res. BCB 519–521/2025 | Pagamento em ativo virtual | Autocustódia, repasse direto | Enquadramento, câmbio, contabilidade | Parecer jurídico se houver uso real | Pendente de confirmação jurídica |
| Marco Civil (guarda de registros) | Serviço operado por PJ | — | — | — | Não aplicável ao protótipo (estudante, sem fins econômicos) |

---

## 15. Pontos fortes que merecem destaque

| Ponto forte | O que foi implementado | Problema que resolve | Evidência | Por que destacar | Limitação a reconhecer |
|---|---|---|---|---|---|
| Identidade dupla por dispositivo | Ed25519 para conteúdo, P-256 para TLS, enrollment com token + prova de posse + CSR, vínculo on-chain | Leituras forjadas por terceiros; mistura de papéis de chave | Código; testes do Oracle; enrollment real do ESP32-001 na VPS | Separação de chaves bem fundamentada é rara em protótipos | Chaves extraíveis fisicamente; certificado emitido manualmente |
| Contrato como autoridade independente | Monotonicidade, latch, contador não decrescente, `dataHash` recalculado | Oracle com defeito gravando estado incoerente | 67 testes Foundry | Defesa em profundidade demonstrável | Não verifica a assinatura (§9.3) |
| Idempotência Oracle–chain | Reconciliação por `sequence` + `dataHash`; 504 → reenvio sem duplicar | Duplicidade sob timeout | Testes de integração; defeito real encontrado e corrigido em bancada | Problema real de sistemas distribuídos, tratado com rigor | Uma instância; nonces sob concorrência |
| OTA governado on-chain com consentimento | Catálogo, proposta, aprovação, exceção de segurança com aviso, hash on-chain, rollback, piso | Atualização silenciosa; downgrade | Testes; 10 cenários de bancada (2026-10-19) | Contribuição de desenho mais original do trabalho | SC-1, SC-2, OTA-1, OTA-2 |
| Leitura consolidada com contador cumulativo | 1 transação/dia, energia persistida | Custo e perda de energia entre leituras | Testes de scheduler; gas medido | Decisão de custo justificável | V/I/P/FP são instantâneos |
| Honestidade documental | Limitações explícitas, achados B1–B10 com estado | Superestimação de resultados | `docs/seguranca.md`, `docs/ota-remoto.md` | Rigor acadêmico | Algumas notas desatualizadas (§16) |
| Engenharia de testes e CI | Foundry, Vitest, Unity nativo, `unittest`, `node --test`; CI com verificação de segredos | Regressões | `.github/workflows/ci.yml` | Reprodutibilidade | Sem invariantes nem testes de propriedade de longo prazo |

**Contribuições por categoria**: *engenharia* — a arquitetura integrada e reprodutível; *experimental* — ainda pendente (precisão, custo controlado, robustez do OTA); *científica* — potencial na análise crítica de garantias por camada e na governança de firmware com consentimento, condicionada a revisão bibliográfica.

---

## 16. Falhas e riscos encontrados

> Tabela da análise original (2026-10-22). Situação atual de cada ID: [§1.1](#11-situação-dos-achados-em-2026-10-23).

| ID | Achado | Onde | Classificação | Gravidade |
|---|---|---|---|---|
| SC-1 | Aprovação/recusa não fixa a proposta | `approveMeterFirmware`, `approveMeterReportInterval`, `reject*` | Confirmado (reproduzido) | Média |
| SC-2 | Owner contorna o consentimento via `setMeterCustomer` | `:444` | Confirmado (reproduzido) | Média (governança) |
| SC-3 | Revogação da ativa + recusa → leituras bloqueadas sem saída | `:638`, `:786`, `:947` | Confirmado (reproduzido) | Média |
| SC-4 | Cobrança ao cliente atual, não ao do período | `_buildBill:549` | Confirmado (código) | Média |
| SC-5 | Sem anulação/estorno de cobrança | contrato | Limitação conhecida | Média (piloto) |
| SC-6 / OR-1 | Assinatura do dispositivo fora da chain | `recordReading`, `ReadingRecorded` | Confirmado | Média (tese) |
| SC-7 | `billedReadingPeriods` redundante | `:212` | Melhoria recomendada | Baixa (gas) |
| SC-8 | `owner` imutável sem recuperação nem *multisig* | `:188` | Limitação conhecida | Alta para piloto |
| SC-9 | "Segurança" definida por número escolhido pelo owner | `proposeMeterFirmware` | Limitação conhecida | Média |
| OTA-1 | Sem assinatura do publicador; VPS comprometida instala qualquer binário | firmware/Oracle/OTA | Limitação conhecida | Alta para piloto |
| OTA-2 | Versão embutida não conferida → reinstalação em loop | `ota.cpp`, `main.cpp` | Provável | Média |
| FW-1 | Chave gerada antes do Wi-Fi (entropia de `esp_random`) | `identity.cpp`, `main.cpp::setup` | Potencial | Baixa/Média |
| FW-2 | Potência negativa descartada silenciosamente | `measurement.cpp`, `report_scheduler.cpp` | Confirmado (comportamento) | Média para experimentos |
| FW-3 | Energia estimada com amostragem de 10% do tempo | `main.cpp::measureIfDue` | Potencial (hipótese de erro) | Média para precisão |
| FW-4 | Dependências e plataforma sem versão fixa no env principal | `platformio.ini` | Melhoria | Baixa |
| OR-2 | Possível colisão de nonce entre medidores concorrentes | `blockchain.ts` | Potencial | Baixa |
| OR-3 | `/device-config` atende medidor desativado | `server.ts:165` | Confirmado | Baixa |
| INF-1 | Oracle/OTA expostos na mesma rede do Anvil com owner desbloqueado e métodos administrativos | `compose*.yaml` | Potencial (pré-condição: RCE) | Alta para piloto |
| INF-2 | Estado do Anvil salvo a cada 30 s | `compose.vps.yaml` | Potencial | Média |
| INF-3 | Operador controla a chain (sem descentralização) | arquitetura | Limitação conhecida | Alta para a tese se não delimitada |
| INF-4 | `cloudflared:latest` | `compose.vps.yaml` | Melhoria | Baixa |
| APP-1 | dApps leem leituras uma a uma e logs desde o bloco 0 | `registry.ts` | Melhoria | Baixa agora; cresce |
| DOC-1 | `docs/ota-remoto.md` §7 diz não haver registro da migração da VPS e aponta para âncora inexistente (`seguranca.md#4-risco-operacional-atual`); `seguranca.md` §4 registra a migração em 2026-10-21 | docs | Confirmado | Baixa |
| DOC-2 | "Consentimento imposto pelo contrato" sem ressalva sobre o owner | `docs/seguranca.md` §1, `ota-remoto.md` §2.1 | Confirmado | Média (afirmação acadêmica) |
| DOC-3 | `services/ota/firmware/` local contém `manifest.json` e `firmware-1.0.1.bin` do fluxo antigo | diretório ignorado | Observação | Info |

**Nenhum P0.** Nenhum achado permite a um terceiro sem acesso privilegiado alterar dados, fundos ou firmware no ambiente de demonstração.

---

## 17. Matriz priorizada de recomendações

> Situação em 2026-10-23: R3, R4 e R5 concluídas; R6 parcial; demais abertas ([§1.1](#11-situação-dos-achados-em-2026-10-23)).

### P1 — Importante (sustenta os objetivos centrais)

| # | Recomendação | Problema/evidência | Arquivos | Testes | Regressão | Dependências | Gas | Esforço | Benefício acadêmico | Quando |
|---|---|---|---|---|---|---|---|---|---|---|
| R1 | Executar o protocolo de calibração e validação (§10.3) | C2; objetivos 1–3 | `config.h`, `calibration.h`, novo relatório de ensaio | Ensaios com referência rastreável | Baixo | Instrumento de referência, laboratório | — | Alto | Muito alto: sem isso não há resultado de medição | Antes da defesa |
| R2 | Emitir a assinatura Ed25519 em `ReadingRecorded` e publicar um verificador independente | SC-6 | `EnergyRegistry.sol`, `blockchain.ts`, `packages/abi`, script verificador | Teste Foundry do evento; teste do verificador com leituras reais e adulteradas | Médio (ABI; migração VPS) | Regenerar ABI | +2–4 mil/leitura (estimativa) | Médio | Muito alto: torna a auditabilidade independente do Oracle | Antes da defesa |
| R3 | Fixar a versão aprovada (`approve…(meterId, expected)`) | SC-1 | contrato, dApp Client, ABI | Proposta trocada → aprovação reverte | Médio | ABI | ~+200 | Baixo | Alto: consentimento verificável | Antes da defesa |
| R4 | Tratar revogação da versão ativa (substituição obrigatória com aviso **ou** aceitar leituras marcadas) | SC-3 | contrato, Oracle `getDeviceConfig` | Revogar → recusar → comportamento definido | Médio | ABI | Desprezível | Baixo | Alto | Antes da defesa |
| R5 | Vincular cobrança ao período do titular | SC-4 | contrato, `batch.ts` | Cobrança atravessando troca reverte | Baixo | ABI | +22 mil/troca, +2 mil/cobrança | Baixo | Alto | Antes da defesa |
| R6 | Reescrever as afirmações sobre consentimento e imutabilidade com as ressalvas SC-2, SC-9, INF-3; corrigir DOC-1 | DOC-1, DOC-2 | `docs/*.md`, `README.md`, monografia | — | Nenhum | — | — | Baixo | Alto (honestidade) | Antes da defesa |
| R7 | Testes de invariantes I1–I5 (§8.6) | Ausência de invariantes | `contracts/test/` | Os próprios | Nenhum | — | — | Médio | Alto | Antes da defesa |
| R8 | Benchmark de gas controlado e metodologia de custo (§11.3) | Números de suíte mista | `contracts/test/` | — | Nenhum | — | — | Baixo | Alto | Antes da defesa |

### P2 — Recomendado

| # | Recomendação | Problema | Arquivos | Testes | Esforço | Quando |
|---|---|---|---|---|---|---|
| R9 | Conferir a versão embutida no binário antes de reiniciar; validar no `publish-firmware.py` | OTA-2 | `ota.cpp`, `publish-firmware.py` | Nativo + bancada | Baixo | Antes da defesa, se houver demonstração ao vivo de OTA |
| R10 | Assinatura do binário OTA com chave offline | OTA-1 | firmware, script de publicação | Binário com assinatura inválida é recusado | Médio | Antes de piloto (pode ser apresentada como extensão) |
| R11 | Sinalizar potência negativa/TC invertido e clipping em `REAL` | FW-2 | `measurement.cpp`, `sensors.cpp` | Nativo | Baixo | Antes dos ensaios |
| R12 | Gerar chaves após Wi-Fi ou com `bootloader_random_enable()` | FW-1 | `identity.cpp`, `tls_identity.cpp` | — | Baixo | Antes de piloto |
| R13 | Cancelamento de não paga (**feito**: `cancelBill`) e estorno de paga com trilha de eventos (pendente) | SC-5 | contrato, dApps | Positivo/negativo | Médio | Antes de piloto |
| R14 | Isolar Anvil (rede interna, proxy também para o Oracle) e tirar o owner do nó | INF-1, SC-8 | compose, scripts | Teste de método bloqueado | Médio | Antes de piloto; documentar antes da defesa |
| R15 | Backup do estado do Anvil e conciliação de pagamentos | INF-2 | scripts VPS | Restauração ensaiada | Baixo | Antes de piloto |
| R16 | Fixar versões (`espressif32`, libs, `cloudflared`) | FW-4, INF-4 | `platformio.ini`, compose | Build reprodutível (hash igual) | Baixo | Antes da defesa (reprodutibilidade) |
| R17 | Reordenar `Reading` e remover `billedReadingPeriods` | §11.4 | contrato | Suíte existente + gas | Baixo | Na próxima reimplantação |
| R18 | Teste de concorrência de nonce no Oracle | OR-2 | `test/integration.test.ts` | N medidores simultâneos | Baixo | Antes de piloto |

### P3 — Futuro

Secure Boot V2 e Flash Encryption ativos; anti-rollback em eFuse; sensor físico de tamper; elemento seguro; separação de domínio (`chainId`/endereço) no texto canônico; medição bidirecional; tarifa por classe/bandeira; rede não controlada só pela distribuidora (L2 pública ou consórcio); indexador de eventos para os dApps; atestação remota da versão em execução.

---

## 18. Plano de evolução em fases

```mermaid
gantt
  dateFormat  YYYY-MM-DD
  title Plano sugerido (ordem relativa; datas ilustrativas)
  section Antes da defesa
  R6 documentação e ressalvas          :a1, 2026-10-23, 3d
  R3 R4 R5 contrato (uma reimplantação) :a2, after a1, 7d
  R2 assinatura em evento + verificador :a3, after a1, 7d
  R7 invariantes, R8 gas                :a4, after a2, 5d
  R16 R9 reprodutibilidade e OTA         :a5, after a2, 4d
  R1 calibração e validação              :a6, 2026-10-23, 30d
  section Antes de piloto
  R10 assinatura OTA                     :b1, after a6, 10d
  R13 R14 R15 R12 R18                    :b2, after b1, 15d
  section Antes de uso regulado
  Medidor homologado, rede neutra, LGPD, contestação :c1, after b2, 60d
```

1. **Antes da defesa**: R6 (barato, protege a narrativa); um único pacote de mudança do contrato com R2, R3, R4, R5 e R17 (uma só migração da VPS, conforme `docs/leitura-consolidada.md` §7, com autorização); R7 e R8; R1 em paralelo, porque é o caminho crítico do objetivo 3.
2. **Antes de piloto**: R10, R13, R14, R15, R12, R18; termo de consentimento LGPD; acordo com a distribuidora.
3. **Antes de uso comercial/regulado**: medidor com aprovação de modelo; integração ao processo da distribuidora; fatura em reais; contestação e refaturamento; governança da chain fora do controle exclusivo de uma parte; avaliação jurídica de ativos virtuais.

---

## 19. Experimentos e testes ainda necessários

| # | Experimento | Pergunta | Métrica | Pré-requisito |
|---|---|---|---|---|
| E1 | Calibração e validação de V, I, P, FP (§10.3) | Qual o erro do protótipo? | Erro relativo, MAE, RMSE, incerteza | Referência rastreável |
| E2 | Energia em 24 h com carga cíclica | A amostragem de 10% é suficiente? | Erro de energia acumulada | E1 |
| E3 | Baixa carga e marcha em vazio | Qual o limiar de partida? | Energia registrada sem carga em 24 h | E1 |
| E4 | Interrupção de energia e reinício | Perda máxima de energia | Wh perdidos vs. tempo desde o checkpoint | Firmware em `REAL` ou `SIMULATION` |
| E5 | OTA com reset durante `PENDING_VERIFY` | O bootloader faz rollback? | Imagem ativa após reset | Bancada; backup de flash |
| E6 | OTA com versão embutida errada (OTA-2) | Confirma o loop? | Número de downloads em 30 min | Bancada |
| E7 | Auditoria independente (após R2) | Um terceiro verifica todas as leituras? | % de leituras verificadas; detecção de adulteração injetada | R2 |
| E8 | Gas controlado (R8) | Custo por operação e crescimento | gas por cenário e N | — |
| E9 | Carga no Oracle | Vazão e correção sob concorrência | leituras/s, duplicatas, erros de nonce | Anvil efêmero |
| E10 | Latência ponta a ponta | Tempo leitura → registro | p50/p95 | VPS ou local |

---

## 20. Conclusão sobre a maturidade

**Estágio**: protótipo de engenharia completo e bem testado no plano lógico (software, protocolo, contrato, aplicações), com validação de bancada do OTA e do caminho de leitura, mas **sem validação metrológica**. Em uma escala de maturidade tecnológica, o software está em nível de validação em ambiente de laboratório; a medição está em nível de conceito implementado.

**O que pode ser afirmado na monografia, com evidência**:
- Leituras simuladas são assinadas por uma identidade de dispositivo, transportadas por mTLS e só registradas se coerentes com o estado on-chain (testes e bancada).
- O firmware só instala binários cujo SHA-256 coincide com o autorizado on-chain, com rollback quando a nova imagem não alcança o Oracle (bancada documentada).
- O contrato impõe monotonicidade, faturamento sem sobreposição e pagamento exato (67 testes na análise; 77 em 2026-10-23).
- O custo de gas por operação, com a metodologia explicitada.

**O que não pode ser afirmado**:
- Que as medições são precisas ou que o protótipo mede energia real.
- Que o consentimento do cliente vincula a distribuidora (SC-2: desde `71e0f61` a troca de titular exige aviso público de 7 dias, mas o owner ainda decide). A aprovação passou a ser sempre da versão vista (SC-1, corrigido em 2026-10-22).
- Que o registro é imutável ou descentralizado no Anvil da VPS.
- Que a autenticidade das leituras é verificável sem confiar no Oracle (até R2).
- Que a solução pode faturar consumidores no Brasil.

**Respostas diretas às perguntas do enunciado**:

- *Resolve o problema que afirma resolver?* Resolve a parte digital (identidade, integridade, rastreabilidade de firmware e de regras); reduz, sem resolver, o problema do Oracle; não resolve ainda a parte física.
- *OTA coerente e seguro?* Coerente e robusto contra falhas e binários corrompidos; seguro contra terceiros na rede; **não** seguro contra comprometimento do Oracle/VPS (sem assinatura do publicador). Para o protótipo, adequado se declarado.
- *Vulnerabilidades ou erros de lógica reais?* SC-1, SC-2, SC-3, SC-4 (confirmados), SC-6 (auditabilidade), OTA-2 (provável). Nenhum P0.
- *O contrato implementa corretamente medição e faturamento?* As regras de leitura e de sobreposição/pagamento estão corretas; a atribuição do titular (SC-4) e a ausência de correção (SC-5) são as lacunas.
- *GAS*: `recordReading` (~245 mil na mediana) e `createBill` dominam; ganhos simples de ~40 mil por leitura e ~22 mil por cobrança sem perda de informação.
- *Arquitetura adequada a um protótipo residencial?* Sim, como demonstração.
- *Cinco a dez melhorias prioritárias*: R1, R2, R3, R4, R5, R6, R7, R8, R9, R16.
- *Trabalhos futuros explícitos*: Secure Boot/Flash Encryption, eFuse, tamper físico, elemento seguro, rede descentralizada, medição bidirecional, tarifa regulada completa (§17 P3).

**Tamper e eFuse** foram tratados de forma breve, conforme pedido: o estado atual (latch on-chain, detecção simulada, eFuses não gravados) está corretamente documentado no repositório e é adequado como trabalho futuro; sua ausência não invalida a contribuição principal, desde que não seja apresentada como implementada.

---

## 21. Referências

### Código e documentos do repositório (estado em `cdcff96`)

- `contracts/src/EnergyRegistry.sol`; `contracts/test/EnergyRegistry.t.sol`; `contracts/test/DemoScenario.t.sol`; `contracts/script/Seed.s.sol`
- `services/oracle/src/{server,validation,blockchain,canonical,authentication}.ts`
- `firmware/esp32/src/{main,ota,ota_version,sensors,sensor_math,measurement,report_scheduler,sequence_store,identity,config}.*`; `firmware/esp32/platformio.ini`
- `services/ota/server.py`; `services/ota/scripts/publish-firmware.py`
- `docker/rpc-gateway/server.js`; `compose.yaml`; `compose.vps.yaml`; `docker/scripts/vps-decide.sh`
- `apps/distributor/src/billing/batch.ts`; `apps/*/src/blockchain/registry.ts`; `packages/ui/src/quote/ethBrl.ts`
- `docs/seguranca.md`; `docs/ota-remoto.md` (incluindo o teste em hardware de 2026-10-19); `README.md`

### Execuções desta auditoria (2026-10-22)

- `forge test --gas-report` (Foundry 1.8.5): 67 testes, 0 falhas.
- Reprodução de SC-1, SC-2 e SC-3 em Anvil efêmero (porta 18777), contrato recém-implantado, contas de desenvolvimento; nó encerrado ao fim.

### Normas e fontes regulatórias (consultadas em 2026-10-22)

- ANEEL — PRODIST: https://www.gov.br/aneel/pt-br/centrais-de-conteudos/procedimentos-regulatorios/prodist
- ANEEL — PRODIST Módulo 5 (versão citada no enunciado, não confirmada como vigente): https://www2.aneel.gov.br/cedoc/aren2021956_prodist_modulo_5_v7.pdf
- ANEEL — notícia da 2ª fase da consulta sobre medidores inteligentes: https://www.gov.br/aneel/pt-br/assuntos/noticias/2026-defeso-eleitoral/medidores-de-energia-eletrica-aneel-abre-segunda-fase-da-consulta-publica
- ANEEL — consulta sobre modernização dos sistemas de medição: https://www.gov.br/aneel/pt-br/assuntos/noticias/2026/aneel-consulta-sociedade-sobre-modernizacao-dos-sistemas-de-medicao
- Fontes setoriais sobre a CP 1/2026 (secundárias): https://www.pv-magazine-brasil.com/2026/06/30/aneel-abre-consulta-publica-sobre-medicao-inteligente-para-consumidores-de-baixa-tensao/ ; https://simpleenergy.com.br/aneel-abre-segunda-fase-da-consulta-publica-sobre-medidores-inteligentes/ ; https://canalsolar.com.br/aneel-consulta-medidores-inteligentes/
- ANEEL — segurança cibernética: https://www.gov.br/aneel/pt-br/assuntos/seguranca/seguranca-cibernetica ; resumo secundário da REN 964/2021: https://www.mattosfilho.com.br/?p=48664
- Inmetro — legislação metrológica em vigor: https://www.gov.br/inmetro/pt-br/assuntos/metrologia-legal/legislacao-metrologica-em-vigor
- Inmetro — documentos normativos de medidores de energia: https://www.gov.br/inmetro/pt-br/assuntos/metrologia-legal/documentos-normativos-para-metrologia-legal/assunto/medidor-de-energia-eletrica
- Portaria Inmetro nº 221/2022 (cópia secundária; confirmar no DOU): https://www.normasbrasil.com.br/norma/portaria-221-2022_432069.html
- Inmetro — dispensa de AIR, revisão do RTM de medidores (2024): https://www.gov.br/inmetro/pt-br/assuntos/regulamentacao/analise-de-impacto-regulatorio/dispensas-de-air/2024/sistemas-de-medicao-ou-medidores-de-energia-eletrica-e-sistemas-de-iluminacao-publica/relatorio
- Lei nº 9.427/1996: https://www.planalto.gov.br/ccivil_03/leis/l9427cons.htm
- Lei nº 8.987/1995: https://www.planalto.gov.br/ccivil_03/leis/l8987compilada.htm
- Lei nº 9.933/1999: https://www.planalto.gov.br/ccivil_03/leis/l9933.htm
- LGPD — Lei nº 13.709/2018: https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm
- Marco Civil — Lei nº 12.965/2014: https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2014/lei/l12965.htm
- CDC — Lei nº 8.078/1990: https://www.planalto.gov.br/ccivil_03/leis/l8078compilado.htm
- ANPD — regulamentações: https://www.gov.br/anpd/pt-br/acesso-a-informacao/institucional/atos-normativos/regulamentacoes_anpd/
- Lei nº 14.478/2022: https://www.planalto.gov.br/ccivil_03/_ato2019-2022/2022/lei/l14478.htm
- Banco Central — FAQ ativos virtuais: https://www.bcb.gov.br/meubc/faqs/p/guarda-e-negociacao-de-moedas-virtuais ; normativos: https://www.bcb.gov.br/estabilidadefinanceira/exibenormativo
- Resoluções BCB 519–521/2025 (resumos secundários; confirmar no BCB): https://www.mattosfilho.com.br/unico/normas-regulamentacao-ativos-virtuais/ ; https://lefosse.com/noticias/alerta/banco-central-regulamenta-o-uso-de-ativos-virtuais-e-o-funcionamento-das-prestadoras-de-servicos-de-ativos-virtuais/
- NR-10 — revisão pela Portaria MTE nº 737/2026 (secundárias): https://conexaotrabalho.portaldaindustria.com.br/publicacoes/detalhe/seguranca-e-saude-do-trabalho/geral/mte-atualiza-nr-10-seguranca-em-instalacoes-eletricas-e-servicos-em-eletricidade/ ; https://cbic.org.br/nova-nr-10-atualiza-regras-para-gestao-dos-riscos-eletricos-e-entra-em-vigor-em-2027/ . O link oficial indicado no enunciado retornou HTTP 404 em 2026-10-22.

### Referências técnicas

- Espressif, *ESP-IDF Programming Guide* (ESP32): seções *Random Number Generation* (`esp_random`, `bootloader_random_enable`), *ADC* (atenuação e faixa recomendada), *Over The Air Updates* (estados `PENDING_VERIFY`, rollback), *Secure Boot V2*, *Flash Encryption*. https://docs.espressif.com/projects/esp-idf/en/stable/esp32/
- JCGM 100:2008, *Guide to the Expression of Uncertainty in Measurement* (GUM).
- IEC 62052-11, IEC 62053-21/22/23, IEC 62056 (não consultadas; citadas como referência de projeto).
- Foundry Book, *Invariant testing* e *Gas reports*: https://book.getfoundry.sh/
