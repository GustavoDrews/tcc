# Contrato inteligente `EnergyRegistry`: o que faz, o que armazena e como flui

Revisão do estado **implementado** de `contracts/src/EnergyRegistry.sol` (`v0.23.0`, 1115 linhas, 17.186 bytes de runtime, abaixo do limite de 24.576 do EIP-170). Para a concepção original veja `docs/tcc/arquitetura_foundry.md`; para comandos e deploy, `contracts/README.md`. Em caso de divergência, vale o código.

## 1. Papel no sistema

O contrato é a **autoridade final de estado**: registra medidores, identidades, firmware, leituras, cobranças e pagamentos, e impõe as regras que o Oracle e os dApps só pré-validam. Ele **não** verifica a assinatura Ed25519 nem o mTLS do dispositivo (o Oracle faz isso fora da cadeia) e não prova nada sobre a medição física.

```text
ESP32 ─(mTLS + Ed25519)─▶ Oracle ─(recordReading / provisionDevice / reportRunningFirmware)─▶ EnergyRegistry
                                                                       ▲              ▲
                          Distributor (owner) ─ cadastro, firmware, tarifa, cobranças ┘              │
                          Client (carteira do cliente) ─ aprova/recusa propostas, paga cobranças ────┘
```

## 2. Papéis e quem pode chamar o quê

| Papel | Quem é | Como é definido | Pode |
|---|---|---|---|
| **Owner** | Carteira da distribuidora | `immutable`, implantador do contrato (sem transferência) | Administrar tudo: pausa, Oracles, medidores, clientes, firmware, intervalo, tarifa, cobranças. Recebe os pagamentos |
| **Oracle** | Conta(s) do serviço `services/oracle` | `authorizeOracle` / `revokeOracle` | `provisionDevice`, `recordReading`, `reportRunningFirmware` |
| **Cliente** | Carteira em `customerForMeter[meterId]` | `setMeterCustomer` ou troca com aviso | Aprovar/recusar propostas do seu medidor, aceitar troca de titular, pagar as próprias cobranças |
| **Qualquer conta** | — | — | Ler tudo; `enforceMeterFirmware` e `applyMeterCustomerChange` depois do aviso de 7 dias |

Não há outros papéis, upgrade (proxy) nem `selfdestruct`. Perder a chave do owner congela a administração para sempre.

## 3. O que é armazenado

### 3.1 Variáveis e constantes globais

| Item | Tipo | Significado |
|---|---|---|
| `owner` | `address immutable` | Distribuidora |
| `paused` | `bool` | Bloqueia só `provisionDevice`, `recordReading` e `reportRunningFirmware` |
| `nextMeterId`, `nextBillId` | `uint256` | Contadores; começam em 1 (0 = inexistente) |
| `tariffWeiPerWh` | `uint256` | Tarifa vigente; copiada (congelada) em cada cobrança |
| `MAX_FUTURE_TIMESTAMP_SKEW` | 5 min | Tolerância de relógio do dispositivo à frente do bloco |
| `MIN_REPORT_INTERVAL` / `MAX_REPORT_INTERVAL` | 60 s / 7 dias | Faixa do período de envio (0 = padrão do firmware) |
| `SECURITY_UPDATE_NOTICE` | 7 dias | Aviso antes de aplicar atualização obrigatória sem o cliente |
| `CUSTOMER_CHANGE_NOTICE` | 7 dias | Aviso antes de trocar o titular sem a anuência dele |
| `MAX_DESCRIPTION_LENGTH` | 160 bytes | Notas de versão do firmware |

### 3.2 Estruturas

| Struct | Campos | Observações |
|---|---|---|
| `Meter` | `id`, `deviceId`, `deviceIdentity`, `publicKey`, `active`, `registeredAt`, `firmwareVersion` (alvo), `tamperDetected`, `lastSequence`, `lastTimestamp`, `lastEnergyWh` | `publicKey == 0` = não provisionado. Os três `last*` sustentam a monotonicidade |
| `Firmware` | `version`, `firmwareHash` (SHA-256), `securityVersion`, `registeredAt`, `authorized`, `description` | Só o hash; o binário fica no servidor OTA |
| `FirmwareProposal` | `version`, `proposedAt`, `enforceableAt` | `enforceableAt = 0` = comum (precisa de aprovação); `> 0` = obrigatória |
| `IntervalProposal` | `intervalSeconds`, `proposedAt`, `exists` | `exists` distingue "propor 0" de "sem proposta" |
| `CustomerChange` | `customer`, `proposedAt`, `effectiveAt` | `customer == 0` = sem troca pendente |
| `Reading` | `timestamp`, `voltageMv`, `currentMa`, `activePowerMw`, `energyWh`, `powerFactor` (×1000, `uint16`), `sequence`, `tamperDetected`, `dataHash` | Leitura consolidada; inteiros em mili-unidades, sem ponto flutuante |
| `Bill` | `id`, `meterId`, `customer`, `periodStart`, `periodEnd`, `startReadingIndex`, `endReadingIndex`, `consumptionWh`, `tariffWeiPerWh`, `amountWei`, `dueDate`, `paid`, `createdAt`, `paidAt`, `cancelled` | Tarifa e cliente congelados na criação; `cancelled` só muda por `cancelBill` |

### 3.3 Mapeamentos

| Mapeamento | Chave → valor | Visibilidade |
|---|---|---|
| `authorizedOracles` | conta → bool | pública |
| `meters` | meterId → `Meter` | privada (`getMeter`) |
| `meterForDeviceId` | deviceId → meterId | pública |
| `meterForPublicKey` | chave Ed25519 → meterId | pública |
| `customerForMeter` | meterId → carteira | pública |
| `customerSinceReadingIndex` | meterId → índice da leitura de entrada do titular atual | pública |
| `customerChanges` | meterId → `CustomerChange` | privada (`getCustomerChange`) |
| `firmwares` / `firmwareVersions` | versão → `Firmware` / lista em ordem de registro | privada (`getFirmware`, `getFirmwareVersions`) |
| `firmwareProposals` | meterId → `FirmwareProposal` | privada (`getFirmwareProposal`) |
| `runningFirmwareVersion` | meterId → versão autodeclarada | pública |
| `runningFirmwareHash` | meterId → SHA-256 da imagem medido pelo dispositivo (0 = não informado) | pública; `isRunningFirmwareDivergent(meterId)` compara com o registro da versão |
| `reportIntervalSeconds` | meterId → período vigente | pública |
| `intervalProposals` | meterId → `IntervalProposal` | privada (`getIntervalProposal`) |
| `readings` | meterId → `Reading[]` (só cresce) | privada (`getReading`, `getLatestReading`, `getReadingCount`) |
| `bills` | billId → `Bill` | privada (`getBill`) |
| `billIdsForMeter` / `billIdsForCustomer` | meterId / carteira → billIds | privada (getters) |
| `billedReadingPeriods` | `keccak256(meterId, início, fim)` → bool (só cobranças ativas; o cancelamento limpa a chave) | privada |
| `billedUntilReadingIndex` | meterId → maior índice final entre as cobranças ativas (recalculado no cancelamento) | privada (otimiza a checagem de sobreposição) |

**Não é armazenado:** binário de firmware, dados pessoais (nome, endereço físico, CPF), certificados mTLS, tokens de enrollment, leituras brutas de 10 s (só a consolidada por período). Nada é apagado: leituras, cobranças (inclusive as canceladas) e versões de firmware ficam para sempre; só propostas pendentes são removidas ao serem decididas/canceladas.

## 4. Ciclo de vida e fluxos

### 4.1 Implantação e configuração (owner)

1. `constructor` → `owner = msg.sender`.
2. `authorizeOracle(oracle)`.
3. `registerFirmware(version, sha256, securityVersion, notas)` → `authorizeFirmware(version)`.
4. `setTariff(weiPerWh)`.

Versão = `major*10000 + minor*100 + patch` (mesma codificação no firmware, em `scripts/publish-firmware.py` e no dApp). `Seed.s.sol` monta esse cenário na demonstração.

### 4.2 Medidor: cadastro, provisionamento e instalação

```mermaid
stateDiagram-v2
    [*] --> Registrado: registerMeter (owner)
    Registrado --> Provisionado: provisionDevice (Oracle, chave Ed25519 única, uma vez)
    Registrado --> Registrado: setMeterFirmware / setMeterReportInterval (owner, sem cliente)
    Provisionado --> ComCliente: setMeterCustomer (owner, primeiro cliente)
    ComCliente --> ComCliente: mudanças só por proposta + decisão do cliente
    Registrado --> Inativo: deactivateMeter
    Provisionado --> Inativo: deactivateMeter
    ComCliente --> Inativo: deactivateMeter
    Inativo --> Registrado: activateMeter
```

- `registerMeter(deviceId, deviceIdentity)`: `deviceId` único (é o mesmo do SAN `urn:tcc:device:<deviceId>`); nasce ativo, sem chave, firmware ou cliente.
- `provisionDevice(meterId, publicKey)` (Oracle, não pausado): medidor ativo, chave não nula, ainda não provisionado e não usada por outro medidor. **Não existe troca de chave**: reset = contrato novo + limpar a NVS do ESP32.
- Para enviar leituras, o medidor precisa de firmware alvo autorizado (`setMeterFirmware` antes de ter cliente).
- `activateMeter`/`deactivateMeter` alternam `active` (aparece como "Inativo" no diagrama, mas é só um flag: chave, firmware e cliente são mantidos). `setDeviceIdentity` altera só a identidade lógica.
- `clearTamper(meterId, reason)` (owner): regulariza um medidor com violação registrada depois da vistoria em campo. Exige `tamperDetected = true` (`TamperNotDetected`) e motivo não vazio (`EmptyTamperClearReason`), zera o latch e emite `TamperCleared(meterId, timestamp, reason)`. As leituras já gravadas mantêm `tamperDetected = true`; uma nova leitura com `true` aciona o latch de novo.

### 4.3 Leitura consolidada (`recordReading`)

Uma transação por medidor por período (24 h por padrão) mais uma extra imediata em tamper. Checagens, nesta ordem:

| # | Regra | Erro |
|---|---|---|
| 1 | Chamador é Oracle autorizado e contrato não pausado | `OracleNotAuthorized` / `ContractPaused` |
| 2 | Medidor existe e está ativo | `InvalidMeter` / `MeterInactive` |
| 3 | Firmware **alvo** definido e autorizado | `FirmwareNotAuthorized` |
| 4 | Código em execução sem divergência (`isRunningFirmwareDivergent` falso; ver abaixo) | `RunningFirmwareMismatch` |
| 5 | `sequence > lastSequence` (anti-replay) | `SequenceNotIncreasing` |
| 6 | `0 < timestamp ≤ bloco + 5 min` e `timestamp > lastTimestamp` | `TimestampInvalid` |
| 7 | `powerFactor ≤ 1000` | `PowerFactorInvalid` |
| 8 | Latch de tamper: depois de `true`, `false` é rejeitado até o owner regularizar (`clearTamper`) | `TamperAlreadyDetected` |
| 9 | `energyWh ≥ lastEnergyWh` (contador cumulativo) | `EnergyCounterDecreased` |
| 10 | `dataHash == keccak256(abi.encode(meterId, timestamp, voltageMv, currentMa, activePowerMw, energyWh, powerFactor, sequence, tamperDetected))` | `DataHashMismatch` |

Se tudo passar: atualiza os `last*`, aciona o latch (emitindo `TamperDetected` quando ele passa de `false` para `true`), adiciona a `Reading` e emite `ReadingRecorded` + `EnergySummaryRecorded` (com o delta de consumo desde a leitura anterior).

O `dataHash` (keccak256 ABI) é **diferente** do SHA-256 do texto canônico que o ESP32 assina (`docs/protocol/esp32-oracle.md`). O segundo prova a origem para o Oracle; o primeiro só garante que os campos gravados são os que o Oracle enviou.

`reportRunningFirmware(meterId, version, imageHash)` (Oracle, quando a versão ou o hash mudam no `/device-config`) grava a versão e o SHA-256 da imagem que o dispositivo **diz** executar. Ele exige só versão registrada (pode ser revogada ou diferente do alvo: o registro do fato é o objetivo) e emite `RunningFirmwareReported(meterId, version, imageHash, matchesRegistered)`.

Enquanto o último `imageHash` for diferente de zero e diferente do `firmwareHash` da versão informada, `recordReading` reverte com `RunningFirmwareMismatch`, inclusive a leitura de tamper. Um relato que confere libera o medidor. `imageHash` zero ("não informado", firmware antigo) não bloqueia.

**Não é atestação:** sem Secure Boot ativo, um firmware adulterado pode informar o hash legítimo. Detalhes em [`ota-remoto.md` §2.2](ota-remoto.md#22-código-do-firmware-em-execução).

### 4.4 Firmware e período de envio com consentimento do cliente

```mermaid
flowchart TD
    A[owner: proposeMeterFirmware] --> B{securityVersion maior que a ativa<br/>ou ativa foi revogada?}
    B -- não --> C[proposta comum<br/>enforceableAt = 0]
    B -- sim --> D[proposta obrigatória<br/>enforceableAt = agora + 7 dias]
    C --> E[cliente: approveMeterFirmware] --> G[firmwareVersion = nova]
    C --> F[cliente: rejectMeterFirmware] --> H[nada muda]
    D --> E
    D -- após 7 dias --> I[qualquer conta: enforceMeterFirmware] --> G
    D -. recusa .-> X[SecurityUpdateMandatory]
```

- **Sem cliente:** `setMeterFirmware` e `setMeterReportInterval` aplicam direto (instalação).
- **Com cliente:** os diretos revertem com `CustomerConsentRequired`; vale só `propose*` → `approve*`/`reject*` do cliente.
- Toda mudança de firmware (direta, aprovada ou forçada) revalida no momento da aplicação (`_applyFirmware`): versão registrada, autorizada, diferente da ativa e com `securityVersion` **≥** a ativa (`SecurityVersionRegression`, anti-rollback on-chain).
- Aprovar/recusar exige informar a versão (ou intervalo) que o cliente viu: se a distribuidora substituiu a proposta nesse meio-tempo, reverte com `ProposalChanged`.
- Período de envio: 0 (padrão do firmware) ou 60 s a 7 dias; não tem caminho obrigatório (o cliente sempre pode recusar).
- `cancelMeterProposals` (owner) retira ambas as propostas.
- O Oracle só **lê** o vigente (`getMeter().firmwareVersion` + `getFirmware().firmwareHash`, `reportIntervalSeconds`) e entrega ao ESP32 em `/device-config`; o ESP32 baixa o binário do OTA e aborta se o SHA-256 não bater.

### 4.5 Titularidade (cliente do medidor)

```mermaid
flowchart LR
    S[sem cliente] -- setMeterCustomer --> C1[cliente A]
    C1 -- proposeMeterCustomer B --> P[troca pendente<br/>effectiveAt = agora + 7 dias]
    P -- A: acceptMeterCustomerChange --> C2[cliente B]
    P -- após 7 dias, qualquer conta: applyMeterCustomerChange --> C2
    P -- owner: cancelMeterCustomerChange --> C1
```

- `setMeterCustomer` só define o **primeiro** cliente (ou reafirma o mesmo). Trocar exige aviso: sem isso, a distribuidora poderia pôr uma carteira própria, aprovar a própria proposta e devolver o medidor no mesmo bloco.
- Ao trocar de titular: propostas pendentes são canceladas (`MeterProposalsCancelled`), firmware e período vigentes se mantêm, e `customerSinceReadingIndex` passa a apontar para a última leitura aceita (a "leitura de entrada"). Cobranças do novo titular não podem começar antes dela (`ReadingsBeforeCustomerPeriod`).
- Cobranças antigas continuam com o `customer` original: o titular anterior ainda é quem pode pagá-las.

### 4.6 Tarifa, cobrança e pagamento

```mermaid
sequenceDiagram
    participant D as Distribuidora (owner)
    participant R as EnergyRegistry
    participant C as Cliente
    D->>R: setTariff(weiPerWh)
    D->>R: createBill(meterId, iInício, iFim, vencimento)
    Note over R: consumo = energyWh[iFim] − energyWh[iInício]<br/>valor = consumo × tarifa (congelada)
    R-->>C: BillCreated
    C->>R: payBill(billId) com msg.value = amountWei
    R->>D: repassa o ETH na mesma transação
    R-->>C: BillPaid
```

`createBill` (owner) exige:
- medidor com cliente e tarifa definida;
- `iInício < iFim < quantidade de leituras`;
- `iInício ≥ customerSinceReadingIndex`;
- vencimento no futuro;
- consumo > 0;
- intervalo `[iInício, iFim)` sem sobreposição com cobranças ativas do medidor (pagas ou não; canceladas não contam). Intervalos adjacentes, que só compartilham a leitura de fronteira, são aceitos, e lacunas antigas podem ser preenchidas depois;
- `consumo × tarifa` sem overflow.

Caminho comum (cobrar depois do último índice cobrado) tem custo constante; só o preenchimento de lacuna percorre as cobranças do medidor.

`payBill`: só o `customer` da cobrança, valor exato, uma vez, e nunca uma cobrança cancelada (`BillAlreadyCancelled`). Marca como paga **antes** de transferir (checks-effects-interactions); se o repasse ao owner falhar, tudo reverte.

**Cancelamento (`cancelBill(billId, reason)`, owner).** Corrige uma cobrança criada errada (tarifa, intervalo, vencimento) **antes** do pagamento:
- reverte com `NotOwner`, `BillNotFound`, `BillAlreadyPaid` (paga não cancela), `BillAlreadyCancelled` ou `EmptyCancelReason`;
- marca `Bill.cancelled = true` e mantém todo o resto do registro (histórico);
- libera o intervalo: limpa a chave exata em `billedReadingPeriods`, a varredura de sobreposição passa a ignorar a cobrança e `billedUntilReadingIndex` é recalculado só com as cobranças ativas (uma leitura por cobrança do medidor, num caminho administrativo raro; em teste Foundry, ~754 mil de gás com 100 cobranças, armazenamento quente). O faturamento normal continua sem varredura;
- emite `BillCancelled(billId, meterId, customer, amountWei, startReadingIndex, endReadingIndex, reason)`; o motivo fica só no evento.

Depois, o owner cria uma cobrança nova para o mesmo intervalo (novo `billId`, tarifa e vencimento atuais). **Não é estorno:** cobrança paga não pode ser cancelada, porque o ETH já foi repassado ao owner e o contrato não guarda saldo para devolver. Corrigir cobrança paga, restituir valores e contestação pelo cliente ficam fora do escopo (§9).

### 4.7 Pausa e Oracles

`pause`/`unpause` são idempotentes. A pausa congela só a entrada de dados vindos do campo (provisionamento, leituras, firmware em execução). Administração, decisões do cliente, cobrança e pagamento **continuam funcionando**. `revokeOracle` emite evento mesmo para conta que não era Oracle.

## 5. Funções de leitura (views)

`getMeter`, `getFirmware`, `getFirmwareVersions`, `getFirmwareProposal`, `getIntervalProposal`, `getCustomerChange`, `getReadingCount`, `getReading` (índice fora do intervalo → panic `0x32`), `getLatestReading` (sem leituras → `InvalidMeter`), `getLastSequence`, `getBill`, `getBillIdsForMeter`, `getBillIdsForCustomer`, `computeDataHash` (pure), mais os getters automáticos dos itens públicos da §3.

Os dApps não têm backend: montam todas as telas a partir dessas views e dos eventos.

## 6. Eventos (trilha de auditoria)

| Domínio | Eventos |
|---|---|
| Administração | `Paused`, `Unpaused`, `OracleAuthorized`, `OracleRevoked`, `TariffUpdated` |
| Medidor e identidade | `MeterRegistered`, `MeterActivated`, `MeterDeactivated`, `DeviceIdentityUpdated`, `DeviceProvisioned` |
| Titularidade | `CustomerAssigned`, `CustomerChangeProposed`, `CustomerChangeCancelled` |
| Firmware | `FirmwareRegistered`, `FirmwareAuthorized`, `FirmwareRevoked`, `MeterFirmwareUpdated`, `RunningFirmwareReported`, `FirmwareUpdateProposed`, `FirmwareUpdateApproved`, `FirmwareUpdateRejected`, `FirmwareUpdateEnforced` |
| Período de envio | `MeterReportIntervalUpdated`, `ReportIntervalProposed`, `ReportIntervalApproved`, `ReportIntervalRejected`, `MeterProposalsCancelled` |
| Leituras | `ReadingRecorded`, `EnergySummaryRecorded`, `TamperDetected`, `TamperCleared` |
| Cobrança | `BillCreated`, `BillPaid`, `BillCancelled` |

Toda mudança de estado relevante emite evento. O histórico de propostas (aprovadas, recusadas, forçadas) existe **só** nos eventos, porque a proposta é apagada ao ser decidida.

## 7. Erros customizados

São 52, todos documentados com NatSpec no contrato. Os mais relevantes por fluxo:

- Acesso: `NotOwner`, `OracleNotAuthorized`, `NotMeterCustomer`, `NotBillCustomer`.
- Leitura: `RunningFirmwareMismatch`, `SequenceNotIncreasing`, `TimestampInvalid`, `TamperAlreadyDetected` (regularização: `TamperNotDetected`, `EmptyTamperClearReason`), `EnergyCounterDecreased`, `DataHashMismatch`, `FirmwareNotAuthorized`, `MeterInactive`, `ContractPaused`.
- Consentimento: `CustomerConsentRequired`, `ProposalChanged`, `SecurityUpdateMandatory`, `NoticePeriodNotElapsed`, `CustomerChangeRequiresNotice`, `CustomerChangeNoticeNotElapsed`.
- Cobrança: `InvalidBillPeriod`, `BillAlreadyExists`, `ReadingsBeforeCustomerPeriod`, `ZeroConsumption`, `IncorrectPaymentAmount`, `BillAlreadyPaid`, `BillAlreadyCancelled`, `EmptyCancelReason`.

`MeterAlreadyRegistered` não é lançado por esta versão: fica para não mudar a ABI publicada.

## 8. Invariantes garantidas pelo contrato

1. `sequence` e `timestamp` de cada medidor são estritamente crescentes.
2. `energyWh` nunca diminui; o consumo de uma cobrança é sempre ≥ 1 Wh.
3. Tamper, uma vez `true`, só volta a `false` por `clearTamper` do owner, com motivo registrado em evento; leituras já gravadas nunca perdem a marcação.
4. Cada `deviceId` e cada chave Ed25519 pertencem a no máximo um medidor; a chave é definida uma única vez.
5. Leituras só entram com firmware alvo autorizado.
6. A `securityVersion` do firmware alvo nunca diminui.
7. Com cliente, firmware e período só mudam com a carteira dele, ou após 7 dias de aviso público em atualização obrigatória.
8. Nenhum trecho de consumo é cobrado por duas cobranças ativas, e o novo titular não paga consumo do anterior. Cobrança cancelada não pode ser paga e não reserva o intervalo.
9. Tarifa e cliente de uma cobrança não mudam depois de criada; pagamento é exato, único e repassado na mesma transação.

Cobertura: `contracts/test/EnergyRegistry.t.sol` (80 testes, positivos e negativos por regra, incluindo fuzz de criar/cancelar/pagar contra um modelo das cobranças ativas) e `contracts/test/DemoScenario.t.sol` (9). Rodar: `cd contracts && forge test -vvv`.

## 9. Limitações e observações da revisão

**Confiança e escopo (já conhecidas e documentadas):**
- **Oracle é ponto de confiança.** O contrato não verifica Ed25519 (a EVM não tem precompile para isso). Um Oracle autorizado e comprometido pode gravar leituras falsas que passam em todas as regras de estado, desde que coerentes (sequence, timestamp e energia crescentes).
- **Medição física não é provada:** calibração só de bancada (não metrológica), tamper simulado, e versão e código em execução autodeclarados (o hash é medido pelo próprio firmware, sem atestação).
- **Rede controlada pelo operador:** no Anvil, o owner também controla a cadeia (inclusive o tempo e a reorganização). "Imutável" aqui significa "auditável pelo histórico do nó", não consenso descentralizado.
- **Owner imutável e único:** sem transferência, multisig ou recuperação de chave.

**Comportamentos que vale saber (não são bugs, mas afetam a operação):**
- **Revogar a versão ativa interrompe as leituras do medidor** (`FirmwareNotAuthorized`) até a troca. Com cliente, a substituta é obrigatória, mas só pode ser forçada depois de 7 dias se ele não aprovar. O consumo não se perde (o contador é cumulativo e a próxima leitura aceita cobre o período), mas a leitura fica atrasada.
- **Cancelamento só de cobrança não paga, sem estorno.** O owner cancela e refatura (§4.6), mas uma cobrança **paga** errada não tem correção on-chain: não há estorno, crédito nem restituição, e o cliente não tem como contestar pelo contrato. O cancelamento é decisão unilateral do owner (o motivo fica no evento, sem aceite do cliente).
- **Vencimento é informativo:** `payBill` aceita pagamento depois do `dueDate`; não há multa, juros nem bloqueio.
- **`createBill` não exige medidor ativo:** é possível faturar um medidor desativado pelo consumo já registrado.
- **Leituras com tamper continuam aceitas:** o latch marca o medidor, mas não bloqueia leituras nem cobranças. A decisão sobre o que fazer fica fora do contrato.
- **Regularização de tamper é confiança no owner:** `clearTamper` não prova on-chain que a vistoria aconteceu; o motivo no evento é só a trilha de auditoria. Os dApps exibem a marcação: medidor (Distributor e Client), aviso "Violação registrada" na cobrança individual e em lote, e badge "Violação" na lista de cobranças e na segunda via quando a leitura final do período tem `tamperDetected = true`.
- **Datas do período da cobrança vêm do relógio do dispositivo** (`Reading.timestamp`), limitado a 5 min no futuro e crescente, não do bloco.
- **Armazenamento cresce sem limite** (`readings`, listas de cobranças). Com 1 leitura/dia por medidor é aceitável para o protótipo. Em escala, o histórico deveria ficar em eventos ou num indexador.
- **`setMeterCustomer` com o mesmo cliente** reemite `CustomerAssigned` sem mudar nada.

Para o roadmap de segurança (OTA assinado, Secure Boot, anti-rollback em eFuse), veja `docs/seguranca.md` e `docs/ota-remoto.md`.
