# Arquitetura implementada

Descreve os fluxos **como estão no código** da `v0.20.0`. Mudanças de contrato da `v0.21.0` à `v0.23.0` (aviso de troca de cliente, `ProposalChanged`, substituta obrigatória de versão revogada, cobrança só do período do titular, não sobreposição de cobranças) estão em [`contrato-inteligente.md`](contrato-inteligente.md). A proposta original do TCC está em [`tcc/arquitetura_foundry.md`](tcc/arquitetura_foundry.md) e não reflete necessariamente o estado atual. Legenda de estado usada abaixo:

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
    T[OTA<br/>só distribui binários]
  end
  subgraph Cadeia
    C[EnergyRegistry<br/>registra e impõe regras]
  end
  subgraph Usuários
    D[Distributor<br/>owner]
    K[Client<br/>cliente]
  end
  F -- leitura assinada, mTLS --> O
  F -- binário por versão --> T
  O -- transações --> C
  D -- leituras e escritas pela carteira --> C
  K -- leituras e escritas pela carteira --> C
```

| Camada | Faz | Não faz |
|---|---|---|
| Firmware | Mede (ou simula), acumula energia, persiste estado na NVS, assina com Ed25519, autentica por mTLS, instala OTA com verificação de SHA-256 | Não decide versão alvo nem período; não envia em modo `REAL` sem calibração |
| Oracle | Autentica (mTLS + Ed25519), valida payload, lê a identidade no contrato, calcula `dataHash`, envia transações idempotentes | Não guarda registro off-chain de dispositivos; não emite certificados (assinatura offline) |
| Contrato | Impõe permissões, monotonicidade, latch de tamper, firmware autorizado, consentimento do cliente, cobrança e pagamento | Não verifica Ed25519 nem a origem física do dado |
| OTA | Serve `/firmware/<versão>.bin` | Não decide nem é confiável para integridade |
| dApps | Leem o contrato e montam transações assinadas pela carteira | Não têm backend; verificações de UI não são autorização |

## 2. Enrollment do dispositivo

Estado: **implementado** (testes de integração do Oracle; firmware em `test_enrollment`). Não há roteiro de validação do enrollment em hardware registrado no repositório (no teste de 2026-10-19 o dispositivo já estava provisionado).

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

Estado: **implementado** (Foundry, Vitest unitário e de integração, `test_scheduler`). **Validado em hardware**: leituras on-chain a cada 2 min com período ajustado on-chain ([`ota-remoto.md` §9](ota-remoto.md#9-teste-em-hardware-2026-10-19), cenário 3).

```mermaid
sequenceDiagram
  autonumber
  participant E as ESP32
  participant O as Oracle :3001 (mTLS)
  participant C as EnergyRegistry
  loop a cada 10 s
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
    C->>C: regras: Oracle, ativo, firmware autorizado, sequence/timestamp, FP, latch, energia, dataHash
    C-->>O: receipt (ReadingRecorded, EnergySummaryRecorded)
    O-->>E: 201 recorded
  end
  Note over E,O: 502/504 → ESP32 reenvia o mesmo payload; 409/422 → descarta
```

Detalhes de serialização e códigos: [`protocol/esp32-oracle.md`](protocol/esp32-oracle.md).

## 4. Configuração remota, OTA e rollback

Estado: **implementado** (Foundry, integração do Oracle, `test_ota_version`). **Validado em hardware** em 2026-10-19 ([`ota-remoto.md` §9](ota-remoto.md#9-teste-em-hardware-2026-10-19)).

```mermaid
sequenceDiagram
  autonumber
  actor Dist as Distribuidora
  actor Cli as Cliente
  participant C as EnergyRegistry
  participant E as ESP32
  participant O as Oracle :3001
  participant T as OTA :3443
  Dist->>C: registerFirmware + authorizeFirmware
  Dist->>C: proposeMeterFirmware / proposeMeterReportInterval
  Cli->>C: approve* (ou reject*; segurança: enforce após 7 dias)
  loop a cada 5 min (ou comando serial o)
    E->>O: POST /device-config {runningFirmwareVersion, runningFirmwareSha256}
    O->>C: getMeter, reportIntervalSeconds, getFirmware
    O-->>E: 200 {targetFirmware, reportIntervalSeconds}
    O->>C: reportRunningFirmware(versão, hash) (só se mudou; após responder)
  end
  alt alvo ≠ versão atual, securityVersion ≥ piso e não falhou antes
    E->>E: checkpoint do contador de energia na NVS
    E->>T: GET /firmware/<versão>.bin
    E->>E: grava na partição OTA calculando SHA-256
    alt SHA-256 = hash on-chain
      E->>E: reinício na imagem nova (PENDING_VERIFY)
    else diferente
      E->>E: Update.abort e versão marcada como falha
    end
  end
  Note over E: imagem nova: o primeiro 200 de /device-config confirma a imagem e eleva o piso
  Note over E: sem alcançar o Oracle em 10 min → rollback para a imagem anterior
```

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
  [*] --> Registrado: registerMeter (ativo, sem chave)
  Registrado --> Provisionado: provisionDevice (Oracle, uma vez)
  Provisionado --> ComFirmware: setMeterFirmware (sem cliente)
  ComFirmware --> ComCliente: setMeterCustomer
  ComCliente --> ComCliente: proposta + aprovação do cliente
  Registrado --> Inativo: deactivateMeter
  Provisionado --> Inativo: deactivateMeter
  ComFirmware --> Inativo: deactivateMeter
  ComCliente --> Inativo: deactivateMeter
  Inativo --> [*]: activateMeter devolve ao estado anterior
```

Leituras só são aceitas com medidor ativo, chave provisionada e firmware alvo autorizado. O diagrama é uma simplificação: `active`, `publicKey`, `firmwareVersion` e `customerForMeter` são campos independentes, e a ordem acima é a do fluxo normal (Seed e dApp).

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

Leituras e consulta de configuração só ocorrem em `TLS_PROVISIONED`.

### Proposta de firmware (on-chain)

```mermaid
stateDiagram-v2
  [*] --> Pendente: proposeMeterFirmware
  Pendente --> Aplicada: approveMeterFirmware (cliente)
  Pendente --> Recusada: rejectMeterFirmware (só se comum)
  Pendente --> Aplicada: enforceMeterFirmware (segurança, após 7 dias, qualquer conta)
  Pendente --> Cancelada: cancelMeterProposals (owner)
  Pendente --> Pendente: nova proposta substitui a anterior (decisão sobre a antiga reverte com ProposalChanged)
```

## 7. Persistência

| Onde | O quê |
|---|---|
| Contrato | Medidores, chaves públicas, firmware, propostas, leituras, cobranças (histórico nunca apagado) |
| NVS `identity` | Par Ed25519 e estado de provisionamento |
| NVS `tlsidentity` | Chave P-256 (PEM) e certificado de cliente |
| NVS `energy` | Sequence, checkpoint do contador (mWh), último envio, notificação de tamper |
| NVS `ota` | Piso de `securityVersion` (`secFloor`), versão com falha (`failed`), período recebido (`reportIntv`), versão tentada (`attempt`) |
| Oracle (`data/`) | Hashes dos tokens de enrollment e CSRs recebidos; nenhum dado de leitura |
| Anvil (volume) | Estado da chain na VPS (`anvil-state/`); recriado a cada `up.sh` local |

Os nomes de namespaces e chaves NVS são estado de dispositivos já gravados: renomeá-los faz o dispositivo perder chaves e contadores.
