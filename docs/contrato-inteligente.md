# Contrato inteligente `EnergyRegistry`: o que faz, o que armazena e como flui

Revisão do estado **implementado** de `contracts/src/EnergyRegistry.sol` (`v0.24.0` + papel de operador desta branch: 892 linhas, 13.489 bytes de runtime — eram 12.687 —, abaixo do limite de 24.576 do EIP-170). Para a concepção original veja `docs/tcc/arquitetura_foundry.md`; para comandos e deploy, `contracts/README.md`. Em caso de divergência, vale o código.

## 1. Papel no sistema

O contrato é a **autoridade final de estado**: registra medidores (com a versão informativa do firmware), identidades, leituras, cobranças e pagamentos, e impõe as regras que o Oracle e os dApps só pré-validam. Ele **não** verifica a assinatura Ed25519 nem o mTLS do dispositivo (o Oracle faz isso fora da cadeia) e não prova nada sobre a medição física.

```text
ESP32 ─(mTLS + Ed25519)─▶ Oracle ─(recordReading / provisionDevice)─▶ EnergyRegistry
                                                         ▲                   ▲
   Distributor ─ API (operador) ─ cadastro, cobranças; carteira do owner ─ tarifa, operadores ┘    │
                          Client (carteira do cliente) ─ aceita transferência, paga cobranças ──┘
```

## 2. Papéis e quem pode chamar o quê

| Papel | Quem é | Como é definido | Pode |
|---|---|---|---|
| **Owner** | Carteira da distribuidora | `immutable`, implantador do contrato (sem transferência) | Governança: pausa, Oracles, **operadores**, `setDeviceIdentity`, tarifa. É operador implícito (pode tudo o que o operador pode). Recebe os pagamentos |
| **Operador** | Conta de serviço (o relayer da API) | `authorizeOperator` / `revokeOperator` (só owner) | `registerMeter`, `activateMeter`, `deactivateMeter`, `setMeterFirmwareVersion`, `setMeterCustomer`, `proposeMeterCustomer`, `cancelMeterCustomerChange`, `clearTamper`, `createBill`, `cancelBill`. **Não** pausa, não autoriza Oracles nem operadores, não muda a tarifa |
| **Oracle** | Conta(s) do serviço `services/oracle` | `authorizeOracle` / `revokeOracle` | `provisionDevice`, `recordReading` |
| **Cliente** | Carteira em `customerForMeter[meterId]` | `setMeterCustomer` ou troca com aviso | Aceitar a troca de titular do seu medidor, pagar as próprias cobranças |
| **Qualquer conta** | — | — | Ler tudo; `applyMeterCustomerChange` depois do aviso de 7 dias |

Não há outros papéis, upgrade (proxy) nem `selfdestruct`. Perder a chave do owner congela a administração para sempre.

## 3. O que é armazenado

### 3.1 Variáveis e constantes globais

| Item | Tipo | Significado |
|---|---|---|
| `owner` | `address immutable` | Distribuidora |
| `paused` | `bool` | Bloqueia só `provisionDevice` e `recordReading` |
| `nextMeterId`, `nextBillId` | `uint256` | Contadores; começam em 1 (0 = inexistente) |
| `tariffWeiPerWh` | `uint256` | Tarifa vigente; copiada (congelada) em cada cobrança |
| `MAX_FUTURE_TIMESTAMP_SKEW` | 5 min | Tolerância de relógio do dispositivo à frente do bloco |
| `CUSTOMER_CHANGE_NOTICE` | 7 dias | Aviso antes de trocar o titular sem a anuência dele |

### 3.2 Estruturas

| Struct | Campos | Observações |
|---|---|---|
| `Meter` | `id`, `deviceId`, `deviceIdentity`, `publicKey`, `active`, `registeredAt`, `firmwareVersion` (informativa), `tamperDetected`, `lastSequence`, `lastTimestamp`, `lastEnergyWh` | `publicKey == 0` = não provisionado. Os três `last*` sustentam a monotonicidade |
| `CustomerChange` | `customer`, `proposedAt`, `effectiveAt` | `customer == 0` = sem troca pendente |
| `Reading` | `timestamp`, `voltageMv`, `currentMa`, `activePowerMw`, `energyWh`, `powerFactor` (×1000, `uint16`), `sequence`, `tamperDetected`, `dataHash` | Leitura consolidada; inteiros em mili-unidades, sem ponto flutuante |
| `Bill` | `id`, `meterId`, `customer`, `periodStart`, `periodEnd`, `startReadingIndex`, `endReadingIndex`, `consumptionWh`, `tariffWeiPerWh`, `amountWei`, `dueDate`, `paid`, `createdAt`, `paidAt`, `cancelled` | Tarifa e cliente congelados na criação; `cancelled` só muda por `cancelBill` |

### 3.3 Mapeamentos

| Mapeamento | Chave → valor | Visibilidade |
|---|---|---|
| `authorizedOracles` | conta → bool | pública |
| `authorizedOperators` | conta → bool (declarado **por último** para não deslocar os *slots* existentes) | pública |
| `meters` | meterId → `Meter` | privada (`getMeter`) |
| `meterForDeviceId` | deviceId → meterId | pública |
| `meterForPublicKey` | chave Ed25519 → meterId | pública |
| `customerForMeter` | meterId → carteira | pública |
| `customerSinceReadingIndex` | meterId → índice da leitura de entrada do titular atual | pública |
| `customerChanges` | meterId → `CustomerChange` | privada (`getCustomerChange`) |
| `readings` | meterId → `Reading[]` (só cresce) | privada (`getReading`, `getLatestReading`, `getReadingCount`) |
| `bills` | billId → `Bill` | privada (`getBill`) |
| `billIdsForMeter` / `billIdsForCustomer` | meterId / carteira → billIds | privada (getters) |
| `billedReadingPeriods` | `keccak256(meterId, início, fim)` → bool (só cobranças ativas; o cancelamento limpa a chave) | privada |
| `billedUntilReadingIndex` | meterId → maior índice final entre as cobranças ativas (recalculado no cancelamento) | privada (otimiza a checagem de sobreposição) |

**Não é armazenado:** firmware (nem binário, nem hash, nem catálogo de versões), dados pessoais (nome, endereço físico, CPF), certificados mTLS, tokens de enrollment, leituras brutas de 10 s (só a consolidada por período). Nada é apagado: leituras e cobranças (inclusive as canceladas) ficam para sempre; só a troca de titular pendente é removida ao ser aplicada/cancelada.

## 4. Ciclo de vida e fluxos

### 4.1 Implantação e configuração (owner)

1. `constructor` → `owner = msg.sender`.
2. `authorizeOracle(oracle)`.
3. `authorizeOperator(relayer)`: a conta de serviço da API (`services/api`). O Seed só faz isso se `RELAYER_ADDRESS` for informado.
4. `setTariff(weiPerWh)`.

`Seed.s.sol` monta esse cenário na demonstração.

### 4.2 Medidor: cadastro, provisionamento e instalação

```mermaid
stateDiagram-v2
    [*] --> Registrado: registerMeter (owner ou operador)
    Registrado --> Provisionado: provisionDevice (Oracle, chave Ed25519 única, uma vez)
    Registrado --> Registrado: setMeterFirmwareVersion (owner ou operador, corrige a versão informativa)
    Provisionado --> ComCliente: setMeterCustomer (owner ou operador, primeiro cliente)
    ComCliente --> ComCliente: troca de titular só por proposta + aviso de 7 dias
    Registrado --> Inativo: deactivateMeter
    Provisionado --> Inativo: deactivateMeter
    ComCliente --> Inativo: deactivateMeter
    Inativo --> Registrado: activateMeter
```

- `registerMeter(deviceId, deviceIdentity, firmwareVersion)`: `deviceId` único (é o mesmo do SAN `urn:tcc:device:<deviceId>`); `firmwareVersion` ≠ 0 (versão gravada no dispositivo, `major*10000 + minor*100 + patch`, só informativa); nasce ativo, sem chave nem cliente.
- `provisionDevice(meterId, publicKey)` (Oracle, não pausado): medidor ativo, chave não nula, ainda não provisionado e não usada por outro medidor. **Não existe troca de chave**: reset = contrato novo + limpar a NVS do ESP32.
- `setMeterFirmwareVersion(meterId, versão)` (owner ou operador, versão ≠ 0) corrige a versão informada, com ou sem cliente, e emite `MeterFirmwareVersionUpdated`. Não há catálogo, hash nem consentimento: a versão nunca condiciona leituras.
- `activateMeter`/`deactivateMeter` alternam `active` (aparece como "Inativo" no diagrama, mas é só um flag: chave, versão e cliente são mantidos). `setDeviceIdentity` altera só a identidade lógica.
- `clearTamper(meterId, reason)` (owner ou operador): regulariza um medidor com violação registrada depois da vistoria em campo. Exige `tamperDetected = true` (`TamperNotDetected`) e motivo não vazio (`EmptyTamperClearReason`), zera o latch e emite `TamperCleared(meterId, timestamp, reason)`. As leituras já gravadas mantêm `tamperDetected = true`; uma nova leitura com `true` aciona o latch de novo.

### 4.3 Leitura consolidada (`recordReading`)

Uma transação por medidor por período (24 h por padrão) mais uma extra imediata em tamper. Checagens, nesta ordem:

| # | Regra | Erro |
|---|---|---|
| 1 | Chamador é Oracle autorizado e contrato não pausado | `OracleNotAuthorized` / `ContractPaused` |
| 2 | Medidor existe e está ativo | `InvalidMeter` / `MeterInactive` |
| 3 | `sequence > lastSequence` (anti-replay) | `SequenceNotIncreasing` |
| 4 | `0 < timestamp ≤ bloco + 5 min` e `timestamp > lastTimestamp` | `TimestampInvalid` |
| 5 | `powerFactor ≤ 1000` | `PowerFactorInvalid` |
| 6 | Latch de tamper: depois de `true`, `false` é rejeitado até o owner regularizar (`clearTamper`) | `TamperAlreadyDetected` |
| 7 | `energyWh ≥ lastEnergyWh` (contador cumulativo) | `EnergyCounterDecreased` |
| 8 | `dataHash == keccak256(abi.encode(meterId, timestamp, voltageMv, currentMa, activePowerMw, energyWh, powerFactor, sequence, tamperDetected))` | `DataHashMismatch` |

Se tudo passar: atualiza os `last*`, aciona o latch (emitindo `TamperDetected` quando ele passa de `false` para `true`), adiciona a `Reading` e emite `ReadingRecorded` + `EnergySummaryRecorded` (com o delta de consumo desde a leitura anterior).

O `dataHash` (keccak256 ABI) é **diferente** do SHA-256 do texto canônico que o ESP32 assina (`docs/protocol/esp32-oracle.md`). O segundo prova a origem para o Oracle; o primeiro só garante que os campos gravados são os que o Oracle enviou.

### 4.4 Versão do firmware (informativa)

O firmware de cada ESP32 é gravado e certificado antes da instalação, e o contrato não controla atualização: não há catálogo, hash, proposta, aprovação, anti-rollback nem relato de código em execução. A versão do cadastro é uma declaração da distribuidora, usada só para consulta e filtros nos dApps; nada garante que o dispositivo realmente a execute (sem Secure Boot ativo e sem atestação, isso fica fora do que o contrato consegue provar).

O intervalo de envio da leitura consolidada também não está no contrato: é fixo no firmware (`REPORT_INTERVAL_MS`, 24 h).

### 4.5 Titularidade (cliente do medidor)

```mermaid
flowchart LR
    S[sem cliente] -- setMeterCustomer --> C1[cliente A]
    C1 -- proposeMeterCustomer B --> P[troca pendente<br/>effectiveAt = agora + 7 dias]
    P -- A: acceptMeterCustomerChange --> C2[cliente B]
    P -- após 7 dias, qualquer conta: applyMeterCustomerChange --> C2
    P -- owner ou operador: cancelMeterCustomerChange --> C1
```

- `setMeterCustomer` só define o **primeiro** cliente (ou reafirma o mesmo). Trocar exige aviso público: sem ele, a distribuidora poderia redirecionar as cobranças do medidor para outra carteira sem que o cliente soubesse.
- Ao trocar de titular, `customerSinceReadingIndex` passa a apontar para a última leitura aceita (a "leitura de entrada"). Cobranças do novo titular não podem começar antes dela (`ReadingsBeforeCustomerPeriod`).
- Cobranças antigas continuam com o `customer` original: o titular anterior ainda é quem pode pagá-las.

### 4.6 Tarifa, cobrança e pagamento

```mermaid
sequenceDiagram
    participant D as Distribuidora (owner ou operador)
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

`createBill` (owner ou operador) exige:
- medidor com cliente e tarifa definida;
- `iInício < iFim < quantidade de leituras`;
- `iInício ≥ customerSinceReadingIndex`;
- vencimento no futuro;
- consumo > 0;
- intervalo `[iInício, iFim)` sem sobreposição com cobranças ativas do medidor (pagas ou não; canceladas não contam). Intervalos adjacentes, que só compartilham a leitura de fronteira, são aceitos, e lacunas antigas podem ser preenchidas depois;
- `consumo × tarifa` sem overflow.

Caminho comum (cobrar depois do último índice cobrado) tem custo constante; só o preenchimento de lacuna percorre as cobranças do medidor.

`payBill`: só o `customer` da cobrança, valor exato, uma vez, e nunca uma cobrança cancelada (`BillAlreadyCancelled`). Marca como paga **antes** de transferir (checks-effects-interactions); se o repasse ao owner falhar, tudo reverte.

**Cancelamento (`cancelBill(billId, reason)`, owner ou operador).** Corrige uma cobrança criada errada (tarifa, intervalo, vencimento) **antes** do pagamento:
- reverte com `NotOwner`, `BillNotFound`, `BillAlreadyPaid` (paga não cancela), `BillAlreadyCancelled` ou `EmptyCancelReason`;
- marca `Bill.cancelled = true` e mantém todo o resto do registro (histórico);
- libera o intervalo: limpa a chave exata em `billedReadingPeriods`, a varredura de sobreposição passa a ignorar a cobrança e `billedUntilReadingIndex` é recalculado só com as cobranças ativas (uma leitura por cobrança do medidor, num caminho administrativo raro; em teste Foundry, ~754 mil de gás com 100 cobranças, armazenamento quente). O faturamento normal continua sem varredura;
- emite `BillCancelled(billId, meterId, customer, amountWei, startReadingIndex, endReadingIndex, reason)`; o motivo fica só no evento.

Depois, o owner cria uma cobrança nova para o mesmo intervalo (novo `billId`, tarifa e vencimento atuais). **Não é estorno:** cobrança paga não pode ser cancelada, porque o ETH já foi repassado ao owner e o contrato não guarda saldo para devolver. Corrigir cobrança paga, restituir valores e contestação pelo cliente ficam fora do escopo (§9).

### 4.7 Pausa, Oracles e operadores

`pause`/`unpause` são idempotentes. A pausa congela só a entrada de dados vindos do campo (provisionamento e leituras). Administração, aceite de transferência, cobrança e pagamento **continuam funcionando**. `revokeOracle` emite evento mesmo para conta que não era Oracle.

`authorizeOperator`/`revokeOperator` (só owner) recusam o endereço zero (`ZeroAddress`) e emitem `OperatorAuthorized`/`OperatorRevoked`; a pausa **não** impede os operadores de trabalhar (cadastro, cobrança e pagamento continuam). Um Oracle não é operador e um operador não é Oracle.

## 5. Funções de leitura (views)

`getMeter`, `getCustomerChange`, `getReadingCount`, `getReading` (índice fora do intervalo → panic `0x32`), `getLatestReading` (sem leituras → `InvalidMeter`), `getLastSequence`, `getBill`, `getBillIdsForMeter`, `getBillIdsForCustomer`, `computeDataHash` (pure), mais os getters automáticos dos itens públicos da §3.

Os dApps não têm backend: montam todas as telas a partir dessas views e dos eventos.

## 6. Eventos (trilha de auditoria)

| Domínio | Eventos |
|---|---|
| Administração | `Paused`, `Unpaused`, `OracleAuthorized`, `OracleRevoked`, `OperatorAuthorized`, `OperatorRevoked`, `TariffUpdated` |
| Medidor e identidade | `MeterRegistered` (com a versão informativa), `MeterFirmwareVersionUpdated`, `MeterActivated`, `MeterDeactivated`, `DeviceIdentityUpdated`, `DeviceProvisioned` |
| Titularidade | `CustomerAssigned`, `CustomerChangeProposed`, `CustomerChangeCancelled` |
| Leituras | `ReadingRecorded`, `EnergySummaryRecorded`, `TamperDetected`, `TamperCleared` |
| Cobrança | `BillCreated`, `BillPaid`, `BillCancelled` |

Toda mudança de estado relevante emite evento. O histórico de trocas de titular (propostas, aceites, cancelamentos) existe **só** nos eventos, porque a troca pendente é apagada ao ser aplicada ou cancelada.

## 7. Erros customizados

São 40, todos documentados com NatSpec no contrato. Os mais relevantes por fluxo:

- Acesso: `NotOwner`, `NotOperator`, `OracleNotAuthorized`, `NotMeterCustomer`, `NotBillCustomer`.
- Leitura: `SequenceNotIncreasing`, `TimestampInvalid`, `TamperAlreadyDetected` (regularização: `TamperNotDetected`, `EmptyTamperClearReason`), `EnergyCounterDecreased`, `DataHashMismatch`, `MeterInactive`, `ContractPaused`.
- Troca de titular: `CustomerChangeRequiresNotice`, `NoPendingCustomerChange`, `CustomerChangeNoticeNotElapsed`, `ProposalChanged`.
- Cobrança: `InvalidBillPeriod`, `BillAlreadyExists`, `ReadingsBeforeCustomerPeriod`, `ZeroConsumption`, `IncorrectPaymentAmount`, `BillAlreadyPaid`, `BillAlreadyCancelled`, `EmptyCancelReason`.

`MeterAlreadyRegistered` não é lançado por esta versão: fica para não mudar a ABI publicada.

## 8. Invariantes garantidas pelo contrato

1. `sequence` e `timestamp` de cada medidor são estritamente crescentes.
2. `energyWh` nunca diminui; o consumo de uma cobrança é sempre ≥ 1 Wh.
3. Tamper, uma vez `true`, só volta a `false` por `clearTamper` do owner ou de um operador, com motivo registrado em evento; leituras já gravadas nunca perdem a marcação.
4. Cada `deviceId` e cada chave Ed25519 pertencem a no máximo um medidor; a chave é definida uma única vez.
5. Com cliente, a carteira só muda após 7 dias de aviso público, ou antes, com o aceite do cliente atual.
6. Nenhum trecho de consumo é cobrado por duas cobranças ativas, e o novo titular não paga consumo do anterior. Cobrança cancelada não pode ser paga e não reserva o intervalo.
7. Tarifa e cliente de uma cobrança não mudam depois de criada; pagamento é exato, único e repassado na mesma transação.
8. Só o owner ou um operador autorizado executa as 10 funções operacionais; só o owner autoriza ou revoga operadores e Oracles, pausa e muda a tarifa. Um operador revogado perde o acesso na chamada seguinte.

Cobertura: `contracts/test/EnergyRegistry.t.sol` (59 testes, positivos e negativos por regra, incluindo fuzz de criar/cancelar/pagar contra um modelo das cobranças ativas), `contracts/test/OperatorRole.t.sol` (20: owner/operador/estranho em cada função delegada, funções só-owner recusam operador, operador não autoriza operador nem age como Oracle, revogação vale na chamada seguinte, `payBill` ao owner, medição de gás e 3 fuzz) e `contracts/test/DemoScenario.t.sol` (10). Total: 89. `forge coverage` em `EnergyRegistry.sol`: 99,61% das linhas, 89,55% dos ramos. Rodar: `cd contracts && forge test -vvv`.

## 9. Limitações e observações da revisão

**Confiança e escopo (já conhecidas e documentadas):**
- **Oracle é ponto de confiança.** O contrato não verifica Ed25519 (a EVM não tem precompile para isso). Um Oracle autorizado e comprometido pode gravar leituras falsas que passam em todas as regras de estado, desde que coerentes (sequence, timestamp e energia crescentes).
- **Medição física não é provada:** calibração só de bancada (não metrológica), tamper simulado, e versão do firmware apenas informada no cadastro (sem atestação do que o dispositivo executa).
- **Rede controlada pelo operador:** no Anvil, o owner também controla a cadeia (inclusive o tempo e a reorganização). "Imutável" aqui significa "auditável pelo histórico do nó", não consenso descentralizado.
- **Owner imutável e único:** sem transferência, multisig ou recuperação de chave.
- **Operador comprometido:** a chave do relayer é uma chave quente. Ela pode cadastrar, ativar/desativar, associar clientes, criar/cancelar cobranças e **regularizar tamper** (`clearTamper`) até o owner revogá-la. Mitigação: motivo obrigatório em evento público, revogação imediata on-chain, trilha em `chain_operations` (`docs/carteiras-e-relayer.md`, `docs/seguranca-portal.md`). Custo de gás: +2.181 por chamada de operador em relação ao owner (`OperatorRole.t.sol::test_OperatorCheckCostsAboutOneColdStorageRead`: 27.662 contra 29.843 em `activateMeter`).

**Comportamentos que vale saber (não são bugs, mas afetam a operação):**
- **Cancelamento só de cobrança não paga, sem estorno.** O owner cancela e refatura (§4.6), mas uma cobrança **paga** errada não tem correção on-chain: não há estorno, crédito nem restituição, e o cliente não tem como contestar pelo contrato. O cancelamento é decisão unilateral do owner (o motivo fica no evento, sem aceite do cliente).
- **Vencimento é informativo:** `payBill` aceita pagamento depois do `dueDate`; não há multa, juros nem bloqueio.
- **`createBill` não exige medidor ativo:** é possível faturar um medidor desativado pelo consumo já registrado.
- **Leituras com tamper continuam aceitas:** o latch marca o medidor, mas não bloqueia leituras nem cobranças. A decisão sobre o que fazer fica fora do contrato.
- **Regularização de tamper é confiança no owner:** `clearTamper` não prova on-chain que a vistoria aconteceu; o motivo no evento é só a trilha de auditoria. Os dApps exibem a marcação: medidor (Distributor e Client), aviso "Violação registrada" na cobrança individual e em lote, e badge "Violação" na lista de cobranças e na segunda via quando a leitura final do período tem `tamperDetected = true`.
- **Datas do período da cobrança vêm do relógio do dispositivo** (`Reading.timestamp`), limitado a 5 min no futuro e crescente, não do bloco.
- **Armazenamento cresce sem limite** (`readings`, listas de cobranças). Com 1 leitura/dia por medidor é aceitável para o protótipo. Em escala, o histórico deveria ficar em eventos ou num indexador.
- **`setMeterCustomer` com o mesmo cliente** reemite `CustomerAssigned` sem mudar nada.

Para o roadmap de segurança (Secure Boot, Flash Encryption, proteção das chaves), veja `docs/seguranca.md`.
