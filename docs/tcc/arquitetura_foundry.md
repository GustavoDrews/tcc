# TCC — Documento de concepção e arquitetura de monitoramento de energia

> **Nota (2026-10-29).** Secure Boot e Flash Encryption foram retirados do escopo do TCC (orientador) e removidos do repositório; as menções abaixo são histórico e ficam como trabalho futuro.

> Este documento reúne proposta, requisitos e fases de evolução; não é uma descrição integral do estado implementado. Use o [README principal](../../README.md) e a documentação de cada componente para comandos, arquitetura atual, resultados verificados e limitações. Fases e requisitos descritos como futuros não devem ser interpretados como funcionalidades implementadas.

## 1. Visão geral

Este documento descreve a arquitetura proposta para o TCC de monitoramento de consumo de energia elétrica residencial utilizando:

- ESP32;
- sensor de tensão ZMPT101B;
- sensor de corrente ZMCT103C / HW-670;
- processamento local das medições;
- comunicação Wi-Fi;
- servidor de OTA para atualização remota do firmware;
- servidor de Oracle para intermediar medições entre a ESP32 e a blockchain;
- Smart Contract em Solidity;
- blockchain compatível com EVM;
- mecanismos de integridade e autenticidade do firmware;
- hash das medições;
- identificação criptográfica dos dispositivos;
- suporte futuro para detecção de violação/lacre.

A arquitetura separa claramente quatro responsabilidades:

```text
                 ┌───────────────────────────┐
                 │ AUTORIDADE DE FIRMWARE     │
                 │                             │
                 │ código                      │
                 │ versão                      │
                 │ assinatura                  │
                 └─────────────┬───────────────┘
                               │
                               ▼
                        ┌─────────────┐
                        │ OTA SERVER  │
                        │             │
                        │ firmware    │
                        │ versões     │
                        │ hashes      │
                        └──────┬──────┘
                               │
                            HTTPS/TLS
                               │
                               ▼
┌──────────────────────────────────────────────────────────────┐
│                           RESIDÊNCIA                         │
│                                                              │
│   ZMPT101B ────────────┐                                     │
│                        │                                     │
│                        ▼                                     │
│                    ┌─────────┐                               │
│   ZMCT103C ───────>│  ESP32  │                               │
│                    │         │                               │
│                    │ Secure  │                               │
│                    │ Boot    │                               │
│                    │ OTA     │                               │
│                    │ Rollback│                               │
│                    └────┬────┘                               │
│                         │                                     │
└─────────────────────────┼─────────────────────────────────────┘
                          │ Wi-Fi / HTTPS
                          ▼
                  ┌─────────────────┐
                  │     ORACLE      │
                  │                 │
                  │ recebe dados    │
                  │ autentica       │
                  │ valida         │
                  │ publica tx      │
                  └────────┬────────┘
                           │
                           ▼
                 ┌─────────────────────┐
                 │   SMART CONTRACT    │
                 │                     │
                 │ dispositivos       │
                 │ firmware           │
                 │ oracles            │
                 │ medições           │
                 │ hashes             │
                 │ tamper             │
                 │ auditoria          │
                 └─────────┬───────────┘
                           │
                           ▼
                      BLOCKCHAIN
```

---

# 2. Objetivo do sistema

O sistema deve permitir que uma residência possua um dispositivo capaz de:

1. medir tensão elétrica;
2. medir corrente elétrica;
3. calcular potência;
4. calcular energia consumida;
5. identificar sua própria identidade;
6. executar firmware autenticado;
7. receber atualizações remotas de firmware de forma segura;
8. enviar medições autenticadas para um Oracle;
9. permitir que o Oracle publique os dados na blockchain;
10. manter um histórico imutável e auditável das medições.

O sistema também deverá permitir que a blockchain mantenha informações sobre:

- identidade do dispositivo;
- firmware autorizado;
- versão do firmware;
- hash do firmware;
- status do medidor;
- medições;
- hash das medições;
- eventos de violação/tamper;
- Oracles autorizados.

---

# 3. Hardware atualmente utilizado

## 3.1 ESP32

Placa utilizada:

```text
ESP32-WROOM-32
DOIT ESP32 DEVKIT V1
```

Funções:

- leitura dos sensores;
- processamento local;
- cálculo das grandezas elétricas;
- comunicação Wi-Fi;
- OTA;
- participação na arquitetura de segurança.

Pinos definidos atualmente:

```text
GPIO35 / D35 -> ZMPT101B OUT
GPIO34 / D34 -> ZMCT103C OUT
```

---

## 3.2 Sensor de tensão

```text
ZMPT101B 0–250 V
```

Função:

- aquisição da tensão AC.

Conexão atual:

```text
VCC -> alimentação
GND -> GND
OUT -> GPIO35
```

---

## 3.3 Sensor de corrente

```text
ZMCT103C / HW-670
```

Função:

- aquisição da corrente AC.

Conexão atual:

```text
VCC -> alimentação
GND -> GND
OUT -> GPIO34
```

O ZMCT103C é utilizado como transformador de corrente.

O condutor monitorado deve atravessar o toroide corretamente. O projeto não deve passar fase e neutro simultaneamente pelo toroide, pois os campos podem se cancelar.

---

## 3.4 Outros itens já adquiridos

- protoboard de 830 pontos;
- kit de jumpers M-M/M-F/F-F;
- multímetro digital.

Não serão adicionados outros componentes ao escopo principal neste momento.

O mecanismo físico do lacre/tamper será desenvolvido posteriormente.

---

# 4. Medições realizadas pela ESP32

A ESP32 deverá calcular localmente:

## 4.1 Tensão RMS

```text
V_RMS
```

Unidade:

```text
V
```

## 4.2 Corrente RMS

```text
I_RMS
```

Unidade:

```text
A
```

## 4.3 Potência aparente

```text
S = V_RMS × I_RMS
```

Unidade:

```text
VA
```

## 4.4 Potência ativa

A potência ativa será obtida a partir das amostras instantâneas:

```text
P = média(v[n] × i[n])
```

Unidade:

```text
W
```

## 4.5 Fator de potência

```text
FP = P / S
```

## 4.6 Energia

A energia será acumulada ao longo do tempo:

```text
E = ∫ P(t) dt
```

A unidade usada no sistema deverá ser definida de forma consistente, preferencialmente:

```text
Wh
```

ou:

```text
kWh
```

---

# 5. Processamento local

As amostras dos sensores não serão enviadas individualmente para a blockchain.

Fluxo:

```text
Sensor
  ↓
ADC
  ↓
amostras
  ↓
offset
  ↓
RMS
  ↓
V / I
  ↓
P
  ↓
energia
```

Somente os resultados necessários serão enviados para o Oracle.

## Tamper simulado nesta etapa

O campo `tamperDetected` acompanha cada `Measurement` e percorre o mesmo fluxo criptografico da
medicao:

```text
ESP32 -> tamperDetected -> assinatura Ed25519 -> Oracle -> EnergyRegistry
```

Como ainda nao existe sensor fisico de lacre ou violacao, o estado e simulado por software usando
comandos do Serial Monitor. `t` alterna o estado e `r` mostra o estado atual. Nenhum GPIO novo,
componente ou alteracao na fiação dos sensores foi introduzido.

O campo participa da serializacao canonica, do SHA-256 e da assinatura Ed25519. O Oracle verifica
a assinatura antes de publicar a transacao, e o contrato registra o estado recebido. O contrato
trata deteccao como estado latched: depois de `true`, uma leitura posterior com `false` e rejeitada.

Esta etapa valida somente o fluxo de software e integridade criptografica. A deteccao fisica sera
implementada posteriormente com um sensor especifico de lacre/violacao.

Exemplo:

```json
{
  "meterId": 1,
  "timestamp": 1791120000,
  "voltageMv": 220400,
  "currentMa": 2310,
  "activePowerMw": 498200,
  "energyWh": 15432,
  "powerFactor": 979
}
```

Os valores acima são apenas um exemplo de estrutura e não são valores reais calibrados.

---

# 6. Calibração

A calibração dos sensores ainda deverá ser determinada experimentalmente.

Os fatores atualmente usados nos testes são provisórios.

Não utilizar valores ADC como se fossem automaticamente volts ou ampères.

A versão final do sistema deve possuir fatores de calibração obtidos com instrumentos de referência.

A calibração deverá ser documentada na metodologia do TCC.

---

# 7. Atualização remota de firmware

A arquitetura final permitirá atualização remota do firmware por OTA.

A ESP32 deverá possuir:

- Secure Boot;
- Flash Encryption;
- OTA;
- verificação de assinatura do firmware;
- rollback;
- mecanismo anti-rollback;
- comunicação segura com o servidor OTA.

A empresa poderá disponibilizar uma nova versão de firmware remotamente, mas a ESP32 somente deverá aceitar uma imagem que passe pelas verificações de segurança definidas para o dispositivo.

Fluxo:

```text
Novo firmware
      ↓
compilação
      ↓
hash
      ↓
assinatura
      ↓
Servidor OTA
      ↓
HTTPS/TLS
      ↓
ESP32
      ↓
verificação da assinatura
      ↓
anti-rollback
      ↓
instalação
      ↓
teste
      ↓
confirmação
      ↓
novo firmware ativo
```

---

# 8. Rollback

Quando uma nova versão for instalada, ela deverá entrar em um estado de validação.

Conceito:

```text
Firmware 1.0
     ↓
OTA
     ↓
Firmware 1.1
     ↓
teste de inicialização
     │
     ├── sucesso → confirmar 1.1
     │
     └── falha → rollback para 1.0
```

Objetivo:

- impedir que uma atualização defeituosa inutilize o dispositivo;
- permitir testes controlados;
- aumentar a disponibilidade do sistema.

---

# 9. Anti-rollback

Uma versão antiga e vulnerável não deverá ser reinstalada depois que uma versão mais segura tiver sido permanentemente adotada.

Exemplo:

```text
versão atual de segurança = 3

Firmware recebido:
versão de segurança = 2

resultado:
REJEITAR
```

Essa proteção deve ficar no mecanismo de segurança do dispositivo, não depender somente do Smart Contract.

---

# 10. Hash do firmware

Cada versão do firmware deverá possuir um hash criptográfico.

Exemplo:

```text
firmware.bin
    ↓
SHA-256
    ↓
firmwareHash
```

Esse hash terá duas finalidades:

1. identificação precisa da imagem de firmware;
2. auditoria e rastreabilidade.

O Smart Contract deverá armazenar o hash da versão de firmware associada ao medidor.

---

# 11. Assinatura do firmware

O firmware deverá ser assinado por uma autoridade responsável pelo processo de desenvolvimento/provisionamento.

A arquitetura recomendada é:

```text
Autoridade de Firmware
        │
        │ chave privada
        ▼
assinatura do firmware
        │
        ▼
Servidor OTA
        │
        ▼
ESP32
        │
        ▼
verificação
```

A chave privada de assinatura não deve ficar armazenada no firmware da ESP32.

Também não deve ficar exposta no servidor OTA de forma insegura.

---

# 12. Oracle

O Oracle será um serviço de backend instalado fora da ESP32 e fora da blockchain.

No protótipo, poderá ficar em um VPS/servidor da empresa.

Função principal:

> Receber dados autenticados da ESP32, validar o conteúdo necessário e publicar uma transação no Smart Contract.

O Oracle não deverá ser responsável pelo processamento elétrico.

O processamento é feito na ESP32.

---

# 13. Localização do Oracle

Arquitetura física/lógica:

```text
ESP32
  │
  │ HTTPS
  ▼
Internet
  │
  ▼
VPS / servidor da empresa
  │
  └── Oracle
```

O Oracle poderá ser hospedado:

- em VPS;
- em servidor dedicado;
- em cloud;
- ou localmente durante desenvolvimento.

Para o TCC, um VPS é suficiente para o protótipo.

---

# 14. Oracle e OTA são serviços diferentes

Mesmo que estejam no mesmo VPS, devem ser tratados como componentes distintos.

```text
VPS
├── Oracle
│   └── ESP32 → Blockchain
│
└── OTA Server
    └── Firmware → ESP32
```

### Canal de medição

```text
ESP32
  ↓
Oracle
  ↓
Smart Contract
```

### Canal de firmware

```text
OTA Server
  ↓
ESP32
```

O Oracle não deve ser usado como servidor de firmware.

---

# 15. Autenticidade das medições

A arquitetura deve permitir verificar que uma medição foi produzida por um dispositivo autorizado.

Conceito:

```text
ESP32
  ↓
dados
  ↓
hash
  ↓
autenticação/assinatura
  ↓
Oracle
  ↓
Smart Contract
```

O Oracle não deverá poder simplesmente substituir:

```text
220,4 V
```

por:

```text
250,4 V
```

e produzir uma medição indistinguível da original.

A estratégia exata de assinatura das mensagens deve ser definida durante a implementação, respeitando as capacidades criptográficas reais da ESP32 e a compatibilidade com a blockchain/EVM.

---

# 16. Identidade do dispositivo

Cada medidor deverá ter um identificador lógico:

```text
meterId
```

Exemplo:

```text
meterId = 1
```

Além disso, deverá existir uma identidade criptográfica do dispositivo.

O Smart Contract deverá possuir uma referência à chave pública ou identificador criptográfico utilizado para autenticar o dispositivo.

Estrutura conceitual:

```text
meterId
deviceId
devicePublicKey
active
```

---

# 17. Separação entre identidade do dispositivo e identidade do Oracle

Existem duas identidades diferentes.

## Dispositivo

Responde:

> "Quem produziu esta medição?"

```text
ESP32
    ↓
assinatura da mensagem
    ↓
identidade do dispositivo
```

## Oracle

Responde:

> "Quem está publicando a transação?"

```text
Oracle
    ↓
carteira blockchain
    ↓
transação
```

Essa separação é fundamental.

```text
ESP32 → autenticidade da medição

Oracle → autenticidade da transação
```

---

# 18. Smart Contract — objetivo

O Smart Contract será o componente responsável pelo registro on-chain.

Ele deve funcionar como um registro auditável de:

- medidores;
- identidade dos dispositivos;
- firmware autorizado;
- versões de firmware;
- Oracles;
- medições;
- hashes;
- eventos de tamper;
- histórico de estados relevantes.

O contrato não deve armazenar o arquivo `.bin` do firmware.

O firmware ficará fora da blockchain.

A blockchain armazenará apenas informações necessárias para identificação e auditoria.

---

# 19. Smart Contract — arquitetura lógica

Uma arquitetura inicial poderá ser:

```text
EnergyRegistry
│
├── Administração
│   ├── owner/admin
│   └── pausabilidade de emergência
│
├── Oracles
│   ├── authorizeOracle
│   └── revokeOracle
│
├── Medidores
│   ├── registerMeter
│   ├── activateMeter
│   └── deactivateMeter
│
├── Dispositivos
│   ├── deviceId
│   ├── devicePublicKey / identity
│   └── status
│
├── Firmware
│   ├── versão
│   ├── hash
│   ├── securityVersion
│   └── histórico
│
├── Leituras
│   ├── tensão
│   ├── corrente
│   ├── potência
│   ├── energia
│   ├── fator de potência
│   ├── timestamp
│   ├── nonce / sequence
│   └── dataHash
│
└── Tamper
    ├── estado
    └── eventos
```

---

# 20. Estrutura conceitual do Medidor

Exemplo:

```solidity
struct Meter {
    uint256 id;
    bytes32 deviceId;
    bool active;
    uint256 registeredAt;
}
```

Inclui `publicKey` Ed25519 gravada uma vez por Oracle autorizado via `provisionDevice`; `bytes32(0)` indica `UNPROVISIONED`. Ver seção 48 para o fluxo de enrollment.

---

# 21. Estrutura conceitual do firmware

Exemplo:

```solidity
struct Firmware {
    uint256 version;
    bytes32 firmwareHash;
    uint256 securityVersion;
    uint256 registeredAt;
    bool authorized;
}
```

O objetivo não é controlar o OTA diretamente, mas registrar qual firmware é considerado válido/autorizado para determinado dispositivo.

---

# 22. Estrutura conceitual da leitura

Exemplo:

```solidity
struct Reading {
    uint256 timestamp;
    uint256 voltageMv;
    uint256 currentMa;
    uint256 activePowerMw;
    uint256 energyWh;
    uint16 powerFactor;
    uint256 sequence;
    bool tamperDetected;
    bytes32 dataHash;
}
```

A estrutura pode ser ajustada na implementação para otimização de gas, desde que mantenha os requisitos funcionais.

---

# 23. Unidades utilizadas no contrato

Não utilizar `float`.

Convenção recomendada:

```text
voltageMv     = milivolts
currentMa     = miliampères
activePowerMw = miliwatts
energyWh      = watt-hora
powerFactor   = escala 0–1000
timestamp     = Unix timestamp
```

Exemplos:

```text
220,4 V
→ 220400 mV
```

```text
2,31 A
→ 2310 mA
```

```text
498,2 W
→ 498200 mW
```

```text
0,979
→ 979
```

A convenção deve ser documentada no contrato e no protocolo da API.

---

# 24. Hash da medição

Cada leitura deve possuir:

```solidity
bytes32 dataHash;
```

A informação utilizada para gerar o hash deve possuir uma representação canônica.

Exemplo:

```text
meterId
timestamp
voltageMv
currentMa
activePowerMw
energyWh
powerFactor
sequence
tamperDetected
```

A serialização/ordenação precisa ser idêntica em todos os componentes que reproduzem/verificam o hash.

Não criar formatos diferentes entre:

```text
ESP32
Oracle
Smart Contract
```

---

# 25. Nonce / sequence / anti-replay

Cada dispositivo deverá possuir um contador monotônico de mensagens.

Exemplo:

```text
sequence = 1
sequence = 2
sequence = 3
...
```

Uma nova leitura deve possuir uma sequência maior que a anterior.

Objetivo:

Impedir que alguém capture uma mensagem antiga e tente publicá-la novamente.

Exemplo:

```text
Mensagem válida:
sequence = 103

Tentativa posterior:
sequence = 103

→ REJEITAR
```

O Smart Contract deverá manter o último sequence registrado por dispositivo.

---

# 26. Timestamp

As leituras deverão possuir timestamp.

O contrato não deve confiar cegamente em qualquer timestamp fornecido.

A arquitetura deve definir regras para:

- timestamp muito futuro;
- timestamp muito antigo;
- repetição;
- ordem temporal.

A validação exata pode ser feita em parte pelo Oracle e complementada pelo Smart Contract.

---

# 27. Controle dos Oracles

Somente Oracles autorizados poderão chamar funções de registro.

Exemplo conceitual:

```solidity
mapping(address => bool) public authorizedOracles;
```

Funções esperadas:

```solidity
authorizeOracle(address oracle)
revokeOracle(address oracle)
```

Controle de acesso:

```text
Administrador
    │
    ├── autoriza Oracle
    └── revoga Oracle
```

Um endereço não autorizado deverá receber `revert`.

---

# 28. Cadastro de medidores

O administrador deverá poder registrar um novo medidor.

Exemplo:

```text
registerMeter(
    deviceId,
    deviceIdentity
)
```

Cada novo medidor deverá possuir:

- ID;
- identidade do dispositivo;
- status;
- firmware inicial;
- informações de registro.

Deve existir mecanismo para desativar medidor.

---

# 29. Ativação e desativação

O contrato deverá possuir estado do medidor:

```text
ACTIVE
INACTIVE
```

Um medidor desativado não deverá aceitar novas leituras.

Exemplo:

```text
deactivateMeter(1)
```

Depois:

```text
recordReading(1, ...)
→ REVERT
```

---

# 30. Registro de firmware

O contrato deverá armazenar ou associar ao dispositivo:

```text
firmwareVersion
firmwareHash
securityVersion
```

A empresa/autoridade autorizada poderá registrar que determinado firmware é permitido.

O contrato não baixa o firmware.

Exemplo:

```text
Firmware 1.3.0
Hash = 0xABC...
Security Version = 4
```

---

# 31. Histórico de firmware

O histórico deve ser preservado.

Não sobrescrever o passado sem deixar rastros.

Exemplo:

```text
1.0.0 → hash A
1.1.0 → hash B
1.2.0 → hash C
```

A blockchain deverá permitir auditoria desse histórico.

---

# 32. Firmware permitido por dispositivo

O ideal é permitir saber:

```text
Medidor 1
firmware autorizado = 1.2.0
hash = 0xABC...
```

Isso é diferente de simplesmente possuir uma lista global de firmwares.

O contrato deverá permitir relacionar:

```text
device/meter
        ↓
firmware autorizado
```

---

# 33. Atualização de firmware

O Smart Contract não executará OTA.

O fluxo será:

```text
Autoridade de firmware
      ↓
assina firmware
      ↓
OTA server
      ↓
ESP32
      ↓
Secure Boot verifica
      ↓
OTA instala
```

Paralelamente, o estado da blockchain poderá ser atualizado:

```text
Firmware 1.2.0
Hash 0xABC...
```

A blockchain serve como registro/auditoria, não como armazenamento do binário.

---

# 34. Tamper / lacre

O hardware do lacre será implementado somente em uma etapa posterior.

Mesmo assim, o Smart Contract já deverá ter suporte para:

```solidity
bool tamperDetected;
```

e evento:

```solidity
event TamperDetected(
    uint256 indexed meterId,
    uint256 timestamp
);
```

Futuro:

```text
lacre aberto
    ↓
sensor
    ↓
ESP32
    ↓
tamperDetected = true
    ↓
Oracle
    ↓
Smart Contract
    ↓
Blockchain
```

---

# 35. Estado de tamper

O sistema deverá distinguir:

```text
tamperDetected = false
```

e:

```text
tamperDetected = true
```

Não é obrigatório resetar automaticamente o estado.

A política poderá ser:

```text
tamper detectado
      ↓
evento imutável
      ↓
medidor marcado
```

Uma posterior reabilitação deverá exigir uma ação administrativa explícita e auditável.

---

# 36. Eventos do contrato

O contrato deverá emitir eventos para facilitar monitoramento e auditoria.

Eventos esperados:

```solidity
MeterRegistered
MeterActivated
MeterDeactivated

OracleAuthorized
OracleRevoked

DeviceIdentityRegistered
DeviceIdentityUpdated

FirmwareRegistered
FirmwareAuthorized
FirmwareRevoked

ReadingRecorded

TamperDetected
TamperCleared / TamperResolved
```

Os nomes podem ser adaptados.

---

# 37. Funções mínimas esperadas

A implementação poderá possuir nomes semelhantes a:

```solidity
registerMeter(...)
activateMeter(...)
deactivateMeter(...)

setDeviceIdentity(...)
getMeter(...)
provisionDevice(meterId, publicKey)

authorizeOracle(...)
revokeOracle(...)

registerFirmware(...)
authorizeFirmware(...)
revokeFirmware(...)
setMeterFirmware(...)

recordReading(...)

getReading(...)
getReadingCount(...)

getLatestReading(...)

getLatestFirmware(...)

getLastSequence(...)
```

Os nomes podem mudar, mas as responsabilidades devem existir.

---

# 38. Funções administrativas

O contrato deve separar claramente:

### Administrador

Pode:

- cadastrar medidor;
- desativar medidor;
- autorizar Oracle;
- revogar Oracle;
- registrar/autorizar firmware;
- atualizar informações administrativas permitidas.

### Oracle

Pode:

- registrar leituras;
- registrar eventos de tamper se esse fluxo for definido;
- executar apenas funções relacionadas à coleta.

### Usuário comum

Pode:

- consultar dados públicos.

Usuários comuns não devem poder modificar o estado.

---

# 39. Pausabilidade de emergência

O contrato pode possuir mecanismo de emergência:

```text
pause()
unpause()
```

Quando pausado:

```text
recordReading(...)
→ REVERT
```

O mecanismo deve ser usado somente para situações de segurança ou manutenção.

A utilização de `pause` deve gerar evento de auditoria.

Não permitir que uma conta comum pause o sistema.

---

# 40. Imutabilidade do Smart Contract

O projeto deve evitar adicionar uma arquitetura de upgrade do contrato sem necessidade.

A ideia principal do TCC é que os registros já gravados sejam auditáveis e não possam ser alterados arbitrariamente.

Se futuramente for usada alguma arquitetura upgradeable, isso deverá possuir:

- controle de acesso forte;
- transparência;
- eventos;
- governança;
- política de atualização.

Para a primeira versão do TCC, preferir um contrato simples e não-upgradeable.

---

# 41. Não armazenar dados desnecessários

Evitar colocar na blockchain:

- nome do morador;
- CPF;
- endereço residencial completo;
- credenciais;
- chaves privadas;
- firmware `.bin`;
- dados pessoais não necessários.

O contrato deve armazenar somente o necessário para:

- identificação;
- medição;
- integridade;
- auditoria;
- controle de acesso.

---

# 42. Arquitetura do Oracle

O Oracle deverá possuir componentes como:

```text
HTTP API
   ↓
Autenticação
   ↓
Validação
   ↓
Normalização
   ↓
Verificação de sequência
   ↓
Preparação de transação
   ↓
Wallet blockchain
   ↓
Smart Contract
```

O Oracle deverá evitar modificar os valores recebidos da ESP32.

Caso exista transformação de unidade, esta deve ser determinística e documentada.

---

# 43. API da ESP32

A ESP32 poderá enviar uma mensagem semelhante a:

```json
{
  "deviceId": "ESP-001",
  "meterId": 1,
  "timestamp": 1791120000,
  "sequence": 105,
  "voltageMv": 220400,
  "currentMa": 2310,
  "activePowerMw": 498200,
  "energyWh": 15432,
  "powerFactor": 979,
  "tamperDetected": false,
  "firmwareVersion": 12,
  "firmwareHash": "0x...",
  "dataHash": "0x...",
  "signature": "0x..."
}
```

O formato real pode ser ajustado durante a implementação.

---

# 44. Validação do Oracle

O Oracle deverá validar, pelo menos:

- dispositivo conhecido;
- medidor ativo;
- formato dos campos;
- timestamp;
- sequence;
- assinatura/autenticação;
- versão do firmware;
- consistência do hash.

Somente depois disso deverá enviar uma transação.

---

# 45. Blockchain

A blockchain não fará:

```text
ler sensor
```

nem:

```text
baixar firmware
```

Ela fará:

```text
armazenar estado
validar regras
registrar medições
emitir eventos
preservar histórico
```

---

# 46. Smart Contract — segurança

A outra IA responsável pela implementação do Foundry deverá considerar:

- controle de acesso;
- validação de parâmetros;
- prevenção de replay;
- controle de sequência;
- validação de medidor;
- validação de Oracle;
- validação de firmware;
- prevenção de registros duplicados;
- eventos de auditoria;
- proteção contra chamadas indevidas;
- minimização de gas;
- uso de tipos inteiros adequados;
- tratamento de overflow/underflow conforme a versão Solidity utilizada.

---

# 47. Assinaturas das medições

O desenho conceitual é:

```text
Payload
   ↓
hash
   ↓
assinatura do dispositivo
   ↓
Oracle
   ↓
verificação
   ↓
Smart Contract
```

Há duas possibilidades arquiteturais:

### Opção A — verificação principal no Oracle

O Oracle verifica a assinatura e o Smart Contract registra o resultado/hash.

### Opção B — verificação também on-chain

O Smart Contract verifica a assinatura ou uma representação criptográfica compatível.

A implementação deve avaliar custos de gas e compatibilidade criptográfica antes de escolher a opção.

O contrato não deve assumir que uma assinatura arbitrária de qualquer algoritmo pode ser verificada diretamente pela EVM.

---

# 48. Enrollment e fonte de verdade da identidade

`EnergyRegistry` e a fonte de verdade permanente para associacao `meterId`, `deviceId`, public key Ed25519 e estado ativo. Oracle e intermediario/validador e consulta o contrato diretamente em enrollment e em cada leitura. `devices.json` foi removido e nao existe registry permanente substituto.

Owner registra meter/deviceId e autoriza Oracle. O meter inicia `UNPROVISIONED`, indicado por public key zero. Um CLI verifica meter ativo e ainda sem chave, gera token aleatorio de 256 bits, define expiracao configuravel (900 segundos por padrao), imprime-o uma vez e persiste somente hash, meterId e expiracao em storage temporario ignorado pelo Git.

devicePublicKey / identity
ESP32 recebe token temporariamente por serial, usa a chave Ed25519 ja persistida para assinar prova de posse e envia `deviceId`, `meterId`, public key, token e prova via HTTPS. Oracle valida token, expiracao, prova e identidade/estado consultados on-chain, chama `provisionDevice` e consome token apos receipt. Reuso e troca de public key sao rejeitados. Firmware persiste `PROVISIONED` em NVS somente apos HTTP 201 e preserva a mesma chave em reboot.

Storage local guarda apenas bootstrap temporario; nunca associacao permanente. Reset de desenvolvimento requer novo deploy e apagamento deliberado da NVS/flash da ESP32 em conjunto. Nao ha reset/rotacao automatica de identidade nesta etapa.

Esta etapa mantém Ed25519 como identidade e assinatura de aplicação. O canal de leitura passa a exigir mTLS, com CA de servidor e CA de clientes distintas; Secure Boot, Flash Encryption, OTA seguro, anti-rollback, secure element ou proteção contra extração física das chaves continuam fora do escopo.

## 48.1 mTLS entre ESP32 e Oracle

`ORACLE_PORT` recebe somente leituras HTTPS com certificado de cliente validado pela Client CA. `ORACLE_ENROLLMENT_PORT` é listener HTTPS separado, limitado a enrollment bootstrap com token de uso único e prova de posse Ed25519. Nenhuma rota de leitura aceita conexão sem mTLS; falha de handshake não degrada para TLS unilateral.

ESP32 confia em Server CA, que valida certificado/SAN do Oracle. Oracle confia em Client CA separada. Client CA private key permanece em estação administrativa; Oracle runtime recebe somente Client CA pública. Certificado cliente contém URI SAN `urn:tcc:device:<deviceId>` e CN igual ao deviceId. Oracle valida cadeia, validade, URI SAN, ativo/provisionado on-chain e igualdade entre identidade certificada e IDs JSON, antes de verificar assinatura Ed25519 e sequência. Contrato e ABI não registram certificado nesta etapa.

Ed25519 e TLS são chaves separadas: Ed25519 autentica enrollment e conteúdo; ECDSA P-256 TLS autentica o handshake. ESP32 gera chave TLS e CSR local; CSR leva apenas informação pública e URI SAN, prova Ed25519 cobre o SHA-256 do CSR. Administrador assina CSR offline e transfere apenas certificado público por Serial. Se on-chain já estiver provisionado, `--tls-only` permite nova emissão com token e mesma chave Ed25519, sem outra transação `provisionDevice`.

Estados: `UNPROVISIONED`, `PROVISIONED` e `TLS_PROVISIONED`. Chave e certificado TLS persistem em NVS entre boots, sem proteção de hardware dedicada. mTLS não previne extração física de chaves nem firmware malicioso. Secure Boot, Flash Encryption, OTA seguro, anti-rollback, secure element, rotação automática e PKI industrial seguem etapas futuras.

---

# 49. Registro de firmware na blockchain

Fluxo:

```text
Firmware compilado
      ↓
SHA-256
      ↓
assinatura
      ↓
plataforma de provisionamento
      ↓
Smart Contract
      ↓
firmwareHash registrado
```

Isso permite comparar posteriormente:

```text
firmware instalado
versus
firmware autorizado
```

desde que a identidade e os mecanismos de confiança do dispositivo sejam corretamente utilizados.

---

# 50. Ataque que a arquitetura deve impedir

Exemplo:

```text
Atacante / operador malicioso
          ↓
modifica mensagem
          ↓
220400 → 280400
```

O sistema deverá detectar a alteração através do mecanismo de integridade/autenticidade escolhido.

Outro exemplo:

```text
Atacante
  ↓
envia firmware não autorizado
  ↓
ESP32
  ↓
Secure Boot
  ↓
REJEITA
```

Outro:

```text
Atacante
  ↓
reenvia medição antiga
  ↓
sequence já utilizado
  ↓
REJEITA
```

---

# 51. Fluxo completo de uma medição

```text
1. Sensor mede
       ↓
2. ESP32 coleta amostras
       ↓
3. ESP32 calcula V/I/P/E
       ↓
4. ESP32 cria payload
       ↓
5. ESP32 calcula dataHash
       ↓
6. ESP32 autentica/assina
       ↓
7. HTTPS para Oracle
       ↓
8. Oracle autentica e valida
       ↓
9. Oracle cria transação
       ↓
10. Smart Contract verifica regras
       ↓
11. Smart Contract armazena leitura
       ↓
12. Blockchain registra
       ↓
13. Evento ReadingRecorded
```

---

# 52. Fluxo completo de atualização OTA

```text
1. Novo firmware é desenvolvido
       ↓
2. Build
       ↓
3. security version definida
       ↓
4. SHA-256 calculado
       ↓
5. firmware assinado
       ↓
6. Firmware colocado no OTA Server
       ↓
7. ESP32 consulta atualização
       ↓
8. Baixa via HTTPS
       ↓
9. Verifica assinatura
       ↓
10. Verifica anti-rollback
       ↓
11. Instala em partição OTA
       ↓
12. Reinicia
       ↓
13. Secure Boot verifica
       ↓
14. Firmware inicia em estado de teste
       ↓
15. Firmware confirma funcionamento
       ↓
16. Nova versão passa a ser válida
```

---

# 53. Fluxo de falha de OTA

```text
Firmware novo
     ↓
download
     ↓
falha na assinatura
     ↓
REJEITA
```

ou:

```text
Firmware novo
     ↓
instala
     ↓
crash
     ↓
não confirma
     ↓
rollback
     ↓
firmware anterior
```

---

# 54. Estrutura Foundry

Projeto:

```text
energy-blockchain/
├── src/
│   └── EnergyRegistry.sol
│
├── test/
│   └── EnergyRegistry.t.sol
│
├── script/
│   ├── Deploy.s.sol
│   └── Seed.s.sol
│
├── lib/
├── foundry.toml
└── README.md
```

A divisão em mais contratos poderá ser feita posteriormente se houver necessidade.

---

# 55. Testes obrigatórios no Foundry

A outra IA deverá implementar testes automatizados para:

## Medidores

- cadastro;
- consulta;
- ativação;
- desativação;
- impedimento de leitura em medidor inativo.

## Oracles

- autorização;
- revogação;
- registro por Oracle autorizado;
- rejeição de Oracle não autorizado.

## Firmware

- registro;
- hash;
- versão;
- security version;
- associação do firmware a medidor;
- histórico;
- rejeição de versão inválida.

## Leituras

- registro válido;
- consulta;
- latest reading;
- sequence;
- timestamp;
- dataHash;
- tamper.

## Segurança

- chamadas não autorizadas;
- replay;
- sequence duplicado;
- parâmetros inválidos;
- medidor inexistente;
- medidor inativo;
- firmware inválido;
- Oracle revogado;
- leitura duplicada, quando aplicável.

## Emergência

- pause;
- unpause;
- comportamento do contrato pausado.

---

# 56. Testes de integração que devem ser feitos posteriormente

Depois dos testes unitários:

```text
Anvil
   ↓
Deploy
   ↓
Oracle simulado
   ↓
dados simulados
   ↓
Smart Contract
```

Depois:

```text
ESP32
   ↓
API
   ↓
Oracle real
   ↓
Anvil / testnet
```

E finalmente:

```text
ESP32
   ↓
Oracle
   ↓
Blockchain
```

---

# 57. Fases propostas de desenvolvimento

As fases abaixo são o plano conceitual original, não uma lista de pendências atualizada. O estado e as pendências confirmadas estão no [README principal](../../README.md).

## Fase 1 — Smart Contract

```text
Solidity
↓
EnergyRegistry
↓
Foundry
↓
testes
```

## Fase 2 — Blockchain local

```text
Anvil
↓
deploy
↓
testes de transações
```

## Fase 3 — Oracle simulado

```text
dados fictícios
↓
Oracle
↓
contrato
```

## Fase 4 — OTA

```text
firmware
↓
assinatura
↓
OTA server
↓
ESP32
```

## Fase 5 — Segurança do dispositivo

```text
Secure Boot
Flash Encryption
Rollback
Anti-Rollback
```

## Fase 6 — Medição real

```text
ZMPT101B
ZMCT103C
↓
calibração
↓
V / A / W / Wh
```

## Fase 7 — Integração completa

```text
ESP32
↓
Oracle
↓
Smart Contract
↓
Blockchain
```

## Fase 8 — Tamper

```text
sensor físico
↓
ESP32
↓
Oracle
↓
Blockchain
```

---

# 58. O que não deve fazer parte do Smart Contract

O Smart Contract não deve:

- armazenar o firmware `.bin`;
- controlar diretamente a ESP32;
- realizar OTA;
- armazenar chaves privadas;
- armazenar dados pessoais desnecessários;
- calcular RMS a partir de milhares de amostras brutas;
- depender de `float`;
- confiar cegamente no Oracle;
- possuir funcionalidades de token/NFT sem necessidade.

---

# 59. Propriedade fundamental da arquitetura

A arquitetura deve preservar a seguinte separação:

```text
ESP32
=
dispositivo de medição

OTA Server
=
distribuição de firmware

Oracle
=
ponte entre dispositivo e blockchain

Smart Contract
=
regras + registro on-chain

Blockchain
=
persistência e auditoria
```

Nenhum componente deve assumir a responsabilidade de todos os outros.

---

# 60. Objetivo de segurança

A arquitetura final deve buscar garantir:

### Integridade do firmware

```text
Secure Boot
```

### Confidencialidade do firmware armazenado

```text
Flash Encryption
```

### Integridade/autenticidade das mensagens

```text
hash + autenticação/assinatura
```

### Segurança do canal

```text
HTTPS/TLS
```

### Proteção contra replay

```text
sequence/nonce
```

### Histórico auditável

```text
Blockchain
```

### Controle dos registros

```text
Smart Contract
```

### Atualização segura

```text
OTA + assinatura + rollback + anti-rollback
```

---

# 61. Pergunta de pesquisa sugerida

> Como integrar dispositivos IoT para monitoramento de consumo de energia elétrica a uma arquitetura baseada em atualização segura de firmware, Oracle e blockchain, garantindo a rastreabilidade das versões de software e a auditabilidade das medições registradas?

---

# 62. Objetivo geral sugerido

> Desenvolver um protótipo de monitoramento de consumo de energia elétrica residencial utilizando ESP32, sensores de tensão e corrente, atualização segura de firmware, Oracle e Smart Contract em blockchain, possibilitando o registro auditável das medições e da identidade do software executado no dispositivo.

---

# 63. Objetivos específicos

1. Desenvolver o sistema de aquisição de tensão e corrente com ESP32.
2. Processar as amostras e calcular tensão, corrente, potência e energia.
3. Calibrar os sensores utilizando referências adequadas.
4. Implementar atualização remota de firmware.
5. Implementar mecanismos de integridade do firmware.
6. Implementar rollback e anti-rollback.
7. Criar identidade para cada dispositivo.
8. Criar o Smart Contract em Solidity.
9. Criar testes automatizados com Foundry.
10. Desenvolver um Oracle para receber e encaminhar medições.
11. Registrar hashes de firmware e medições na blockchain.
12. Implementar suporte para tamper/lacre.
13. Avaliar as propriedades de integridade, auditabilidade e limitações da arquitetura.

---

# 64. Especificação para a IA que irá implementar o Foundry

A IA responsável pelo desenvolvimento Solidity deve tratar este documento como especificação funcional inicial.

## Prioridade

Implementar primeiro:

```text
EnergyRegistry.sol
```

e:

```text
EnergyRegistry.t.sol
```

## O contrato deve contemplar

- administração;
- controle de Oracles;
- cadastro de medidores;
- identidade de dispositivos;
- versões de firmware;
- hashes de firmware;
- security version;
- associação firmware ↔ medidor;
- leituras;
- hash das leituras;
- sequência/nonce;
- timestamp;
- tamper;
- eventos;
- consultas;
- pausa de emergência, se implementada;
- validações;
- testes completos.

## Regras obrigatórias

1. Apenas contas autorizadas podem registrar leituras.
2. Apenas a autoridade administrativa pode autorizar/revogar Oracles.
3. Leituras só podem ser registradas para medidores válidos e ativos.
4. Leituras devem respeitar sequence/nonce.
5. Não usar `float`.
6. Usar unidades inteiras bem documentadas.
7. `firmwareHash` deve ser armazenado como `bytes32`.
8. `dataHash` deve ser armazenado como `bytes32`.
9. O histórico relevante não deve ser apagado.
10. Eventos devem registrar mudanças importantes.
11. Tamper deve existir no modelo mesmo que o hardware seja implementado mais tarde.
12. O contrato não deve armazenar firmware binário.
13. Não implementar OTA dentro do contrato.
14. Criar testes positivos e negativos.
15. Aplicar boas práticas de segurança Solidity.
16. Evitar complexidade desnecessária.
17. Não adicionar token, NFT, pagamento ou funcionalidades sem relação com o TCC.

---

# 65. Resultado esperado

Ao final, a arquitetura deverá apresentar:

```text
┌─────────────────────┐
│     SENSORES        │
│ V + I               │
└──────────┬──────────┘
           │
           ▼
┌─────────────────────┐
│       ESP32         │
│                     │
│ processamento       │
│ identidade          │
│ Secure Boot         │
│ Flash Encryption    │
│ OTA                 │
│ Rollback            │
│ Anti-Rollback       │
└──────────┬──────────┘
           │
           │ HTTPS/TLS
           ▼
┌─────────────────────┐
│       ORACLE        │
│                     │
│ autenticação        │
│ validação           │
│ transação           │
└──────────┬──────────┘
           │
           ▼
┌─────────────────────┐
│   SMART CONTRACT    │
│                     │
│ medidores           │
│ dispositivos        │
│ firmware            │
│ Oracles             │
│ leituras            │
│ hashes              │
│ sequence            │
│ tamper              │
│ eventos             │
└──────────┬──────────┘
           │
           ▼
┌─────────────────────┐
│     BLOCKCHAIN      │
│                     │
│ histórico imutável  │
│ auditoria           │
└─────────────────────┘
```

---

# 66. Resumo final

A arquitetura proposta é baseada em cinco camadas principais:

```text
1. DISPOSITIVO
   ESP32 + sensores

2. FIRMWARE / OTA
   firmware assinado + Secure Boot
   + Flash Encryption + rollback
   + anti-rollback

3. ORACLE
   backend responsável por intermediar
   as medições

4. SMART CONTRACT
   regras e registro auditável

5. BLOCKCHAIN
   persistência e histórico
```

O ponto central da arquitetura é que:

> **A ESP32 mede e autentica; o servidor OTA distribui firmware; o Oracle transporta e publica; o Smart Contract valida as regras e registra; a blockchain preserva o histórico.**

O lacre físico será implementado posteriormente, mas seu suporte lógico deve existir desde a primeira versão do Smart Contract.

As metas, opções e fases propostas neste documento registram o desenho acadêmico; não representam, por si só, o estado atual do software ou resultados experimentais.

## HTTPS/TLS entre ESP32 e Oracle — estado atual

Leituras usam `POST /readings` em listener HTTPS com mTLS obrigatório. Enrollment usa listener HTTPS separado, autenticado por token temporário e prova de posse Ed25519; ele não aceita leituras. A ESP32 valida a CA e identidade do servidor, e o Oracle valida o certificado cliente, resolve sua identidade on-chain e verifica a assinatura Ed25519 do payload antes da transação. Consulte [protocolo ESP32–Oracle](../protocol/esp32-oracle.md) para os detalhes operacionais.

Secure Boot V2 está preparado, mas não ativado em hardware. O OTA atual usa HTTPS e SHA-256, sem assinatura de firmware verificada pelo dispositivo ou anti-rollback. Calibração validada, sensor físico de tamper, Flash Encryption e proteção contra extração física de chaves permanecem limitações; veja o [README principal](../../README.md) e a documentação do firmware.
