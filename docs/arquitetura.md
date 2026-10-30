# Arquitetura implementada

Descreve os fluxos **como estão no código** da `v0.24.0`, depois da remoção da atualização remota de firmware (OTA) por orientação do orientador (2026-10-28): cada ESP32 sai com um firmware gravado e certificado, a versão fica só como campo informativo do cadastro e o intervalo de envio é fixo (24 h). Regras do contrato (aviso de troca de cliente, cobrança só do período do titular, não sobreposição de cobranças) estão em [`contrato-inteligente.md`](contrato-inteligente.md). A proposta original do TCC está em [`tcc/arquitetura_foundry.md`](tcc/arquitetura_foundry.md) e não reflete necessariamente o estado atual. Legenda de estado usada abaixo:

- **Implementado:** existe no código e é coberto por testes automatizados.
- **Validado em hardware:** além disso, exercitado na ESP32 real (com data e método registrados).
- **Pendente:** planejado, não implementado.

## 1. Camadas e responsabilidades

```mermaid
flowchart TB
  subgraph Campo
    S[Sensores ZMPT101B / ZMCT103C] --> F[Firmware ESP32<br/>mede, acumula, assina]
  end
  subgraph Servidor
    O[Oracle<br/>valida e publica]
    A[API do portal<br/>autentica e opera]
    P[(PostgreSQL)]
  end
  subgraph Cadeia
    C[EnergyRegistry<br/>registra e impõe regras]
  end
  subgraph Usuários
    D[Distributor<br/>owner]
    K[Client<br/>cliente]
  end
  F -- leitura assinada, mTLS --> O
  O -- transações --> C
  D -- leituras: JSON-RPC --> C
  D -- login, operações --> A
  A --> P
  A -- transações de operador --> C
  D -- tarifa e operadores: carteira do owner --> C
  K -- leituras e escritas pela carteira --> C
```

| Camada | Faz | Não faz |
|---|---|---|
| Firmware | Mede (ou simula), acumula energia, persiste estado na NVS, assina com Ed25519, autentica por mTLS, consulta o latch de tamper | Não se atualiza pela rede; não envia em modo `REAL` sem calibração |
| Oracle | Autentica (mTLS + Ed25519), valida payload, lê a identidade no contrato, calcula `dataHash`, envia transações idempotentes | Não guarda registro off-chain de dispositivos; não emite certificados (assinatura offline) |
| Contrato | Impõe permissões, monotonicidade, latch de tamper, aviso público na troca de titular, cobrança e pagamento | Não verifica Ed25519 nem a origem física do dado |
| API do portal | Autentica funcionários (senha, sessão), aplica os perfis, simula e assina as operações do dia a dia com a chave de **operador**, grava operações e auditoria, confere a evidência das transações do owner | Não tem a chave do owner; não espelha medidores, clientes nem cobranças; não é o Oracle |
| dApp Client | Lê o contrato e monta transações assinadas pela carteira do cliente | Não tem backend; verificações de UI não são autorização |
| dApp Distributor | Login, telas por perfil, leitura do contrato pelo RPC; pede as escritas à API; tarifa e operadores na carteira do owner | Não decide permissão: a API e o contrato decidem |

## 2. Enrollment do dispositivo

Estado: **implementado** (testes de integração do Oracle; firmware em `test_enrollment`). O enrollment completo foi refeito no ESP32-001 ao cadastrá-lo na VPS (2026-10-21 e 2026-10-27; ver [`seguranca.md` §4](seguranca.md#4-estado-da-vps)), mas não há roteiro de validação em hardware registrado no repositório.

```mermaid
sequenceDiagram
  autonumber
  actor Op as Operador
  participant CLI as Oracle CLI
  participant E as ESP32
  participant O as Oracle :3002
  participant C as EnergyRegistry
  participant CA as Client CA (offline)
  Op->>CLI: npm run enrollment:create -- --meter-id N
  CLI->>C: getMeter(N) (ativo, sem chave)
  CLI-->>Op: token de uso único (só o SHA-256 fica gravado)
  Op->>E: serial e:<token>
  E->>E: gera/carrega Ed25519 e P-256; CSR (CN e URI SAN do deviceId)
  E->>O: POST /enrollment {deviceId, meterId, publicKey, token, proof, tlsCsr}
  O->>O: token válido? prova Ed25519 sobre tcc-enrollment-v2 (inclui SHA-256 do CSR); openssl req -verify; SAN
  O->>C: getMeter(N) e deviceId coincide
  O->>C: provisionDevice(N, publicKey)
  O-->>E: 201 provisioned
  E->>E: estado PROVISIONED na NVS
  Op->>CA: sign-client-csr.sh (fora do Oracle)
  Op->>E: serial c:<certificado base64>
  E->>E: confere chave e CN; estado TLS_PROVISIONED
```

Renovação só do certificado: `--tls-only` gera um token para um medidor já provisionado; o Oracle exige a mesma chave pública e não chama `provisionDevice` de novo.

## 3. Leitura periódica

Estado: **implementado** (Foundry, Vitest unitário e de integração, `test_scheduler`). **Validado em hardware**: o ESP32-001 (medidor 4 na VPS) enviou leituras em modo `REAL` em 2026-10-27 ([`seguranca.md` §4](seguranca.md#4-estado-da-vps)).

```mermaid
sequenceDiagram
  autonumber
  participant E as ESP32
  participant O as Oracle :3001 (mTLS)
  participant C as EnergyRegistry
  loop a cada 5 s
    E->>E: mede, soma energia (checkpoint NVS a cada 5 min)
  end
  Note over E: período venceu (24 h padrão) ou tamper novo
  E->>E: reserva sequence na NVS, texto canônico, SHA-256, assinatura Ed25519
  E->>O: POST /readings (certificado de cliente)
  O->>O: deviceId do URI SAN = JSON; lock por dispositivo
  O->>C: meterForDeviceId / getMeter (ativo, provisionado)
  O->>O: verifica Ed25519 com a chave on-chain
  O->>C: reconcilia: sequence já confirmada com o mesmo dataHash?
  alt já registrada
    O-->>E: 200 already-recorded
  else nova
    O->>C: simulate + recordReading(..., dataHash) [bloco pending]
    C->>C: regras: Oracle, ativo, sequence/timestamp, FP, latch, energia, dataHash
    C-->>O: receipt (ReadingRecorded, EnergySummaryRecorded)
    O-->>E: 201 recorded
  end
  Note over E,O: 502/504 → ESP32 reenvia o mesmo payload; 409/422 → descarta
```

Detalhes de serialização e códigos: [`protocol/esp32-oracle.md`](protocol/esp32-oracle.md).

## 4. Consulta do latch de tamper

Estado: **implementado** (integração do Oracle, `test_scheduler`).

```mermaid
sequenceDiagram
  autonumber
  actor Dist as Distribuidora
  participant C as EnergyRegistry
  participant E as ESP32
  participant O as Oracle :3001
  Dist->>C: clearTamper(meterId, motivo) após vistoria
  loop a cada 5 min (ou comando serial o)
    E->>O: POST /device-config {} (mTLS; o corpo é descartado)
    O->>C: getMeter
    O-->>E: 200 {meterId, tamperDetected}
  end
  Note over E: tamperDetected = false e latch local confirmado → o ESP32 limpa o latch e volta a relatar o sensor
```

O endpoint só lê o contrato: não há versão alvo, hash de firmware nem período de envio. Um firmware anterior (1.4.0), que ainda envia `runningFirmwareVersion` no corpo, continua funcionando: o Oracle ignora o corpo.

## 5. Cobrança e pagamento

Estado: **implementado** (Foundry, testes dos dApps e integração com Anvil).

```mermaid
sequenceDiagram
  autonumber
  actor Dist as Distribuidora (owner)
  actor Cli as Cliente
  participant C as EnergyRegistry
  Dist->>C: setTariff(weiPerWh)
  Dist->>C: createBill(meterId, início, fim, vencimento)
  C->>C: consumo = energyWh(fim) − energyWh(início); tarifa congelada
  C-->>Dist: BillCreated
  Cli->>C: payBill(billId) com msg.value = amountWei
  C->>C: marca paga e transfere ao owner (revert desfaz tudo)
  C-->>Cli: BillPaid
```

Antes do pagamento, o owner pode cancelar uma cobrança errada com `cancelBill(billId, motivo)` (ação "Cancelar" na página de cobranças do Distributor). O registro fica marcado como cancelado, `payBill` passa a reverter e o mesmo intervalo de leituras pode receber uma cobrança nova. Cobrança paga não é cancelável: não há estorno (detalhes em [`contrato-inteligente.md`](contrato-inteligente.md) §4.6).

```mermaid
stateDiagram-v2
  [*] --> EmAberto: createBill
  EmAberto --> Paga: payBill (cliente, valor exato)
  EmAberto --> Cancelada: cancelBill (owner, motivo no evento)
  Paga --> [*]
  Cancelada --> [*]
```

"Vencida" é só exibição nos dApps (`dueDate` passado); on-chain a cobrança continua em aberto e pagável.

A cotação ETH/BRL exibida nos dApps é só informativa e não participa do cálculo.

## 6. Máquinas de estados

### Medidor (on-chain)

```mermaid
stateDiagram-v2
  [*] --> Registrado: registerMeter (com a versão informativa do firmware; ativo, sem chave)
  Registrado --> Provisionado: provisionDevice (Oracle, uma vez)
  Provisionado --> ComCliente: setMeterCustomer
  ComCliente --> ComCliente: troca de titular (proposta + aviso de 7 dias)
  Registrado --> Inativo: deactivateMeter
  Provisionado --> Inativo: deactivateMeter
  ComCliente --> Inativo: deactivateMeter
  Inativo --> [*]: activateMeter devolve ao estado anterior
```

Leituras só são aceitas com medidor ativo e chave provisionada (a versão do firmware, informada no `registerMeter`, não entra na decisão). O diagrama é uma simplificação: `active`, `publicKey` e `customerForMeter` são campos independentes, e a ordem acima é a do fluxo normal (Seed e dApp).

### Tamper (latch)

```mermaid
stateDiagram-v2
  [*] --> Normal
  Normal --> Detectado: leitura com tamperDetected = true (evento TamperDetected)
  Detectado --> Detectado: leituras seguintes precisam manter true
  Detectado --> Normal: clearTamper(meterId, motivo) pelo owner após vistoria (evento TamperCleared)
  note right of Detectado: false depois de true reverte TamperAlreadyDetected
```

Regularização: a distribuidora vistoria o medidor e chama `clearTamper` no dApp (motivo obrigatório, gravado no evento). O ESP32 vê `tamperDetected: false` no próximo `/device-config` (até 5 min; o reboot antecipa) e limpa o latch local da NVS; se o sensor ainda indicar violação, uma nova leitura com `true` trava o medidor de novo. Leituras antigas mantêm a marcação.

Hoje a detecção vem de um simulador acionado pela serial (`t`); não há sensor físico (**pendente**).

### Provisionamento no firmware (NVS)

```mermaid
stateDiagram-v2
  [*] --> UNPROVISIONED
  UNPROVISIONED --> PROVISIONED: 201 em POST /enrollment
  PROVISIONED --> TLS_PROVISIONED: certificado importado (c:...)
  TLS_PROVISIONED --> TLS_PROVISIONED: boots seguintes
```

Leituras e a consulta do latch de tamper só ocorrem em `TLS_PROVISIONED`.

### Troca de titular (on-chain)

```mermaid
stateDiagram-v2
  [*] --> Pendente: proposeMeterCustomer (owner)
  Pendente --> Aplicada: acceptMeterCustomerChange (cliente atual)
  Pendente --> Aplicada: applyMeterCustomerChange (após 7 dias, qualquer conta)
  Pendente --> Cancelada: cancelMeterCustomerChange (owner)
  Pendente --> Pendente: nova proposta substitui a anterior (aceite da antiga reverte com ProposalChanged)
```

## 6.1 Portal da distribuidora: login e operação pelo relayer

Estado **implementado** na branch `feat/autenticacao-distribuidora` (não mesclada nem implantada). Detalhes: `docs/autenticacao-rbac.md`, `docs/api.md`, `docs/carteiras-e-relayer.md`.

```mermaid
sequenceDiagram
    participant U as Funcionário (navegador)
    participant A as API
    participant D as PostgreSQL
    participant G as RPC Gateway
    participant R as EnergyRegistry
    U->>A: POST /auth/login {usuário, senha}
    A->>D: limite de tentativas; busca; Argon2id (hash fictício se o usuário não existe)
    A->>D: cria a sessão (só o SHA-256 do token)
    A-->>U: cookie HttpOnly + permissões + csrfToken
    U->>A: POST /meters (cookie, X-CSRF-Token, Origin, Idempotency-Key)
    A->>D: sessão válida? permissão meters.register? chain_operations = pending
    A->>G: eth_call (simulação)
    G->>R: simula registerMeter
    A->>A: assina com a chave do operador (nonce de pending; trava consultiva)
    A->>D: grava nonce, hash e bytes assinados
    A->>G: eth_sendRawTransaction
    G->>R: registerMeter (msg.sender = operador autorizado)
    A->>G: receipt
    A->>D: confirmed + evento de auditoria
    A-->>U: 201 {txHash, result.meterId}
    U->>G: confere o receipt (RPC público) e segue o fluxo do wizard
```

Falha parcial: se o receipt não chega a tempo, a operação fica `unknown` (202) e **nunca** é reassinada; `GET /operations/{id}` confere o receipt ou reenvia os mesmos bytes. A governança (tarifa, autorizar/revogar operador) é assinada na carteira do owner e a API só confere a evidência (`POST /governance/transactions`).

Máquina de estados de uma operação:

```mermaid
stateDiagram-v2
  [*] --> pending: pedido aceito
  pending --> failed: simulação recusada (contractError)
  pending --> submitted: assinada e enviada
  submitted --> confirmed: receipt com sucesso
  submitted --> failed: revertida / perdida (dropped, chain_reset)
  submitted --> unknown: sem receipt a tempo
  unknown --> confirmed: reconciliação encontra o receipt
  unknown --> failed: perdida
```

**Fora do escopo desta entrega (futuro, sem especificação):** configuração de Wi-Fi dos medidores pelo cliente. O mecanismo atual (rede compilada no firmware) não mudou, e o dApp Client também não.

## 7. Persistência

| Onde | O quê |
|---|---|
| Contrato | Medidores (com a versão informativa do firmware), chaves públicas, Oracles e operadores, troca de titular pendente, leituras, cobranças (histórico nunca apagado) |
| PostgreSQL (API) | Usuários (hash Argon2id), sessões (SHA-256 do token), rótulos de carteiras, operações pedidas (`chain_operations`) e auditoria *append-only*; **não** espelha dados do contrato |
| NVS `identity` | Par Ed25519 e estado de provisionamento |
| NVS `tlsidentity` | Chave P-256 (PEM) e certificado de cliente |
| NVS `energy` | Sequence, checkpoint do contador (mWh), último envio, notificação de tamper |
| Oracle (`data/`) | Hashes dos tokens de enrollment e CSRs recebidos; nenhum dado de leitura |
| Anvil (volume) | Estado da chain na VPS (`anvil-state/`); recriado a cada `up.sh` local |

Os nomes de namespaces e chaves NVS são estado de dispositivos já gravados: renomeá-los faz o dispositivo perder chaves e contadores. Dispositivos que rodaram o firmware com OTA ainda têm o namespace `ota` na NVS; o firmware atual não o lê nem o apaga (fica órfão e sem efeito).
