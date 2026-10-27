# Energy Registry

Smart Contract em Solidity para registro auditável de medições de energia, identidade de dispositivos e versões de firmware.

Este repositório é a primeira etapa do TCC de monitoramento residencial com ESP32, sensores ZMPT101B/ZMCT103C, Oracle, OTA e blockchain compatível com EVM.

## Escopo atual

O contrato implementado controla:

- medidores e identidade dos dispositivos;
- Oracles autorizados;
- versões, hashes e `securityVersion` de firmware;
- firmware associado a cada medidor;
- leituras usando unidades inteiras;
- hash canônico de cada leitura;
- sequência monotônica contra replay;
- timestamps crescentes;
- estado de tamper;
- associação de carteiras de cliente e medidor;
- tarifa simples e cobranças em ETH nativo;
- eventos de auditoria para medidores, firmware, leituras, tamper e cobranças;
- pausa emergencial.

O contrato **não** armazena firmware binário, executa OTA, lê sensores, calcula RMS, processa dados brutos ou guarda chaves privadas.

## Arquitetura

```text
ZMPT101B + ZMCT103C
          |
          v
        ESP32
  medição e processamento local
          |
       HTTPS/TLS
          v
       Oracle
  autenticação e publicação
          |
          v
  EnergyRegistry.sol
          |
          v
      Blockchain
```

Fluxo separado de firmware:

```text
Autoridade de firmware -> OTA Server -> ESP32
```

O Oracle não distribui firmware. O contrato registra hash e metadados de firmware, mas não participa do download ou instalação.

| Componente | Responsabilidade |
| --- | --- |
| ESP32 | Ler sensores, calcular grandezas e produzir payload autenticado |
| OTA Server | Distribuir o binário de firmware via HTTPS (sem assinatura; integridade pelo SHA-256 on-chain) |
| Oracle | Receber payload, validar assinatura e publicar transação |
| `EnergyRegistry` | Aplicar regras e registrar estado auditável |
| Blockchain | Preservar histórico e eventos |

## Estrutura do repositório

```text
contracts/
├── foundry.toml
├── src/EnergyRegistry.sol
├── test/
│   ├── EnergyRegistry.t.sol
│   └── DemoScenario.t.sol
├── script/
│   ├── Deploy.s.sol
│   └── Seed.s.sol
└── lib/forge-std/          # submodule
```

## EnergyRegistry

Arquivo: [src/EnergyRegistry.sol](src/EnergyRegistry.sol)

### Administração

O endereço que implanta o contrato torna-se `owner`. Apenas ele pode:

- cadastrar, ativar e desativar medidores;
- atualizar identidade de dispositivo;
- autorizar e revogar Oracles;
- registrar, autorizar e revogar firmware;
- associar firmware a medidor;
- associar carteira de cliente, definir tarifa e criar cobranças;
- pausar e despausar o contrato.

Não existe arquitetura de upgrade, token, NFT, DAO ou governança. Cobranças usam ETH nativo diretamente no contrato, sem token ou intermediário.

### Oracle

Um Oracle precisa ser autorizado antes de chamar `recordReading`:

```solidity
authorizeOracle(address oracle)
revokeOracle(address oracle)
```

Oracle autorizado não pode cadastrar medidores, modificar firmware ou alterar identidades. Oracle revogado perde imediatamente a permissão de registrar leituras.

### Medidor

```solidity
struct Meter {
    uint256 id;
    bytes32 deviceId;
    bytes32 deviceIdentity;
    bytes32 publicKey;       // Ed25519; zero até o Oracle provisionar o dispositivo
    bool active;
    uint256 registeredAt;
    uint256 firmwareVersion; // firmware alvo atribuído pela distribuidora
    bool tamperDetected;
    uint256 lastSequence;
    uint256 lastTimestamp;
    uint256 lastEnergyWh;    // contador cumulativo da última leitura aceita
}
```

Cadastro começa com o medidor ativo, mas sem chave pública, firmware ou cliente. A chave pública é gravada uma única vez pelo Oracle em `provisionDevice(meterId, publicKey)` durante o enrollment; `meterForDeviceId` e `meterForPublicKey` resolvem o medidor a partir do `deviceId` e da chave.

O cadastro começa sem firmware associado. Uma leitura só é aceita quando o medidor está ativo e possui firmware autorizado.

Funções principais:

```solidity
registerMeter(bytes32 deviceId, bytes32 deviceIdentity)
activateMeter(uint256 meterId)
deactivateMeter(uint256 meterId)
setDeviceIdentity(uint256 meterId, bytes32 deviceIdentity)
provisionDevice(uint256 meterId, bytes32 publicKey) // Oracle, uma vez por medidor
getMeter(uint256 meterId)
customerForMeter(uint256 meterId)
meterForDeviceId(bytes32 deviceId)
meterForPublicKey(bytes32 publicKey)
```

### Firmware

Firmware é identificado por versão e hash. O `.bin` permanece fora da blockchain.

```solidity
struct Firmware {
    uint256 version;
    bytes32 firmwareHash;
    uint256 securityVersion;
    uint256 registeredAt;
    bool authorized;
    string description; // notas da versão (1 a 160 bytes), exibidas ao cliente
}
```

Fluxo administrativo:

```text
registerFirmware(version, hash, securityVersion, description) -> authorizeFirmware
  medidor sem cliente: setMeterFirmware / setMeterReportInterval (aplica direto)
  medidor com cliente: proposeMeterFirmware / proposeMeterReportInterval -> cliente approve*/reject*
                       segurança (nível maior) ou substituta de versão vigente suspensa: não recusável; enforceMeterFirmware por qualquer conta após 7 dias
```

O consentimento do cliente é imposto pelo contrato: com cliente associado, as funções diretas revertem com `CustomerConsentRequired`, e só `customerForMeter[meterId]` decide (`NotMeterCustomer`). `setMeterCustomer` só associa o primeiro cliente (ou reafirma o atual); trocar um cliente já associado exige `proposeMeterCustomer`, que fica em aviso público por `CUSTOMER_CHANGE_NOTICE` (7 dias) antes de `applyMeterCustomerChange` (qualquer conta), salvo se o cliente atual aceitar antes (`acceptMeterCustomerChange(meterId, novaCarteira)`, que reverte com `ProposalChanged` se a troca foi substituída depois que ele a viu); o owner pode retirar a troca (`cancelMeterCustomerChange`) e a pendente é lida por `getCustomerChange`. Sem esse aviso, a distribuidora poderia associar uma carteira própria, aprovar a própria proposta e devolver o medidor no mesmo bloco. Quando a troca vale, as propostas pendentes de firmware e de período, inclusive de segurança, cujo aviso de 7 dias recomeça numa nova proposta, e emite `MeterProposalsCancelled` se havia alguma; reatribuir o mesmo cliente não cancela nada. Propostas: `getFirmwareProposal`, `getIntervalProposal`; constantes `SECURITY_UPDATE_NOTICE` (7 dias) e `MAX_DESCRIPTION_LENGTH` (160 bytes). Detalhes: [`docs/ota-remoto.md`](../docs/ota-remoto.md#21-governança-e-consentimento-do-cliente).

O `foundry.toml` liga o otimizador padrão do solc (`optimizer_runs = 200`). Ele não altera o código-fonte e mantém o bytecode (~15 KB) longe do limite EIP-170 de 24.576 bytes.

Uma versão revogada não pode ser usada para novas leituras: medidores que a têm como alvo passam a receber `FirmwareNotAuthorized` em `recordReading`. O histórico fica preservado em `getFirmwareVersions()`.

`securityVersion` não pode diminuir para um medidor. Isso representa a proteção de anti-rollback no registro on-chain; o ESP32 aplica o mesmo piso localmente antes de instalar.

A versão é codificada como `major * 10000 + minor * 100 + patch` (`1.1.0` → `10100`), a mesma usada pelo firmware e pelo dApp. O `firmwareHash` é o SHA-256 do binário: o ESP32 só instala o binário que o reproduz.

Configuração remota por medidor (lida pelo Oracle em `POST /device-config`; fluxo em [`docs/ota-remoto.md`](../docs/ota-remoto.md)):

- `reportIntervalSeconds(meterId)`: período de envio da leitura consolidada. `0` = padrão do firmware; senão entre `MIN_REPORT_INTERVAL` (60 s) e `MAX_REPORT_INTERVAL` (7 dias), ou `ReportIntervalInvalid`.
- `runningFirmwareVersion(meterId)`: última versão que o dispositivo declarou executar, registrada pelo Oracle. Precisa estar registrada (pode estar revogada). É autodeclarada, não é atestação.

Funções principais:

```solidity
registerFirmware(uint256 version, bytes32 firmwareHash, uint256 securityVersion, string description)
authorizeFirmware(uint256 version)
revokeFirmware(uint256 version)
setMeterFirmware(uint256 meterId, uint256 version)
setMeterReportInterval(uint256 meterId, uint256 intervalSeconds) // owner
reportRunningFirmware(uint256 meterId, uint256 version)          // Oracle
proposeMeterFirmware(uint256 meterId, uint256 version)            // owner, medidor com cliente
proposeMeterReportInterval(uint256 meterId, uint256 intervalSeconds) // owner, medidor com cliente
approveMeterFirmware / rejectMeterFirmware(uint256 meterId, uint256 version)                  // cliente do medidor
approveMeterReportInterval / rejectMeterReportInterval(uint256 meterId, uint256 intervalSeconds) // cliente do medidor
enforceMeterFirmware(uint256 meterId)                             // qualquer conta, só segurança após o aviso
cancelMeterProposals(uint256 meterId)                             // owner
getFirmware(uint256 version)
getFirmwareVersions()
```

### Leituras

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

Convenção de unidades:

| Campo | Unidade |
| --- | --- |
| `voltageMv` | milivolts |
| `currentMa` | miliampères |
| `activePowerMw` | miliwatts |
| `energyWh` | watt-hora |
| `powerFactor` | escala de `0` a `1000` |
| `timestamp` | Unix timestamp |

Não são usados `float` ou valores decimais no contrato.

## Validações de `recordReading`

`recordReading` só pode ser chamado por Oracle autorizado e rejeita quando:

- contrato está pausado;
- medidor não existe ou está inativo;
- firmware não está associado ou foi revogado;
- `sequence` não é maior que o último sequence;
- timestamp é zero, está muito no futuro ou não é crescente;
- `powerFactor` é maior que `1000`;
- tamper anteriormente detectado tenta voltar para `false`;
- o contador `energyWh` é menor que o da última leitura aceita (`EnergyCounterDecreased`);
- `dataHash` não corresponde ao payload.

O limite de timestamp futuro é `MAX_FUTURE_TIMESTAMP_SKEW`, atualmente cinco minutos. Não há limite de idade absoluta (leitura antiga): nem o contrato nem o Oracle o impõem hoje; a ordem é garantida apenas pelo `timestamp` estritamente crescente por medidor.

Toda leitura aceita emite `ReadingRecorded` e `EnergySummaryRecorded` (com `previousEnergyWh`, `energyWh` e o consumo do período).

## Hash canônico

`firmwareHash` e `dataHash` são conceitos distintos:

- `firmwareHash`: identifica imagem de firmware;
- `dataHash`: identifica conteúdo de medição.

O contrato calcula:

```solidity
keccak256(
    abi.encode(
        meterId,
        timestamp,
        voltageMv,
        currentMa,
        activePowerMw,
        energyWh,
        powerFactor,
        sequence,
        tamperDetected
    )
)
```

Oracle e ESP32 deverão reproduzir exatamente essa ordem e codificação. `computeDataHash` facilita essa reprodução e os testes.

## Sequence e anti-replay

Cada medidor mantém `lastSequence`:

```text
novo sequence > lastSequence
```

Mensagem repetida ou retrocedida é rejeitada. O Oracle não mantém registro off-chain: ele consulta `lastSequence` no contrato para responder de forma idempotente a um reenvio (`already-recorded`), mas a regra é imposta aqui.

## Tamper

Tamper é persistido no estado do medidor. A primeira leitura com `tamperDetected = true` emite:

```solidity
TamperDetected(uint256 indexed meterId, uint256 timestamp)
```

Depois disso, leituras com `tamperDetected = false` são rejeitadas até o owner regularizar o medidor após vistoria em campo:

```solidity
clearTamper(uint256 meterId, string reason) // owner; emite TamperCleared(meterId, timestamp, reason)
```

A regularização exige violação registrada (`TamperNotDetected`) e motivo não vazio (`EmptyTamperClearReason`). As leituras já gravadas mantêm `tamperDetected = true`; uma nova leitura com `true` aciona o latch de novo. O sensor físico do lacre ainda não faz parte deste repositório.

## Cobranças e pagamento em ETH

`setMeterCustomer(meterId, customer)` associa a carteira do primeiro cliente pelo administrador; trocas posteriores passam por `proposeMeterCustomer` e pelo aviso de 7 dias (ver acima). Quando a troca vale (aceita pelo cliente atual ou aplicada após o aviso), `customerSinceReadingIndex(meterId)` passa a apontar para a última leitura aceita antes dela (a "leitura de entrada"), e `createBill` rejeita com `ReadingsBeforeCustomerPeriod` qualquer cobrança que comece antes dela: o consumo do titular anterior, inclusive o lido durante o aviso, não pode ser cobrado do novo, então deve ser cobrado antes de a troca valer. O primeiro cliente assume as leituras de instalação (índice 0). `setTariff(weiPerWh)` define uma tarifa global inteira em wei/Wh. Cada cobrança registra o cliente e congela a tarifa vigente, além dos índices/timestamps das leituras, consumo Wh, valor wei, vencimento e estado/timestamps de pagamento.

`createBill(meterId, startReadingIndex, endReadingIndex, dueDate)` calcula consumo diretamente das leituras existentes (`energia final - energia inicial`). O índice final deve ser posterior ao inicial, o consumo precisa ser positivo e o intervalo não pode se sobrepor a outra cobrança do mesmo medidor (regra abaixo). O contador é persistido na NVS do ESP32 e `recordReading` rejeita decréscimo, então o histórico on-chain é sempre não decrescente.

**Não sobreposição.** Uma cobrança `(início, fim)` cobra os segmentos de consumo entre essas duas leituras, ou seja, o intervalo semiaberto `[início, fim)`. O contrato rejeita com `BillAlreadyExists` qualquer cobrança cujo intervalo se sobreponha ao de outra cobrança do mesmo medidor: duplicada, parcial, que contenha ou que esteja contida em outra. Intervalos adjacentes, como `(0, 2)` e `(2, 4)`, e o faturamento fora de ordem continuam aceitos; medidores diferentes são independentes; a troca de cliente ou de tarifa não libera consumo já cobrado. O contrato guarda o maior índice já cobrado por medidor: uma cobrança que começa nele ou depois (o faturamento normal) tem custo constante; só o preenchimento de uma lacuna anterior percorre as cobranças do medidor. Cobranças pagas também contam, então consumo já pago nunca é cobrado de novo. Essa regra entrou depois da `v0.21.0` e está no contrato da VPS desde a reimplantação de 2026-10-21 (ver [`docs/seguranca.md`](../docs/seguranca.md), B1). Só cobranças ativas contam: uma cobrança cancelada libera o intervalo (abaixo).

**Cancelamento.** `cancelBill(billId, reason)` (owner) cancela uma cobrança **não paga**: marca `cancelled = true` sem apagar o registro, faz `payBill` reverter com `BillAlreadyCancelled`, libera o intervalo (chave exata, varredura e maior índice cobrado passam a considerar só as cobranças ativas) e emite `BillCancelled` com o motivo, que não é armazenado. O owner então cria uma cobrança nova para o mesmo intervalo. Cobrança paga reverte com `BillAlreadyPaid`: não há estorno (o ETH já foi repassado ao owner). Motivo vazio reverte com `EmptyCancelReason`; cancelar de novo, com `BillAlreadyCancelled`.

`getBill`, `getBillIdsForMeter` e `getBillIdsForCustomer` consultam cobranças. `payBill(billId)` exige a carteira associada e o valor exato; marca como paga e transfere ETH diretamente ao `owner` (distribuidora). Uma falha na transferência reverte a operação. Eventos `CustomerAssigned`, `TariffUpdated`, `BillCreated`, `BillPaid` e `BillCancelled` registram as mudanças.

### Seed local

`script/Seed.s.sol` é exclusivo para Anvil local. Em uma implantação vazia, autoriza a carteira administrativa como Oracle (a autorização permanece após o Seed), registra o firmware `10000` (1.0.0) e 3 medidores, associa as contas Anvil 1–3 (clientes A, B, C) e publica leituras acumulativas mensais. Cria 12 cobranças históricas pagas (ids 1–12) e 3 pendentes (ids 13–15); o medidor 3 fica com o último período sem cobrança, para o faturamento em lote. Por fim registra `10100` (1.1.0, comum) e `10200` (1.2.0, segurança) e deixa propostas pendentes: firmware 1.1.0 para o cliente A, 1.2.0 para o cliente B e período de envio de 12 h para o cliente A. Consumo mensal residencial (~130–220 kWh) e tarifas de 81×10⁹ e depois 86×10⁹ wei/Wh, que equivalem a ~R$ 0,98 e ~R$ 1,04/kWh com o ETH a ~R$ 12.100 (out/2026). A referência em R$ é só de demonstração: o contrato guarda wei/Wh, e o equivalente varia com a cotação. `test/DemoScenario.t.sol` valida o cenário. Não usar em rede pública.

## Eventos

O contrato emite eventos para:

- medidores: `MeterRegistered`, `MeterActivated`, `MeterDeactivated`, `DeviceIdentityUpdated`, `DeviceProvisioned`, `CustomerAssigned`;
- Oracles: `OracleAuthorized`, `OracleRevoked`;
- firmware: `FirmwareRegistered`, `FirmwareAuthorized`, `FirmwareRevoked`, `MeterFirmwareUpdated`, `RunningFirmwareReported`;
- propostas e consentimento: `FirmwareUpdateProposed`, `FirmwareUpdateApproved`, `FirmwareUpdateRejected`, `FirmwareUpdateEnforced`, `ReportIntervalProposed`, `ReportIntervalApproved`, `ReportIntervalRejected`, `MeterProposalsCancelled`, `MeterReportIntervalUpdated`;
- leituras: `ReadingRecorded`, `EnergySummaryRecorded`, `TamperDetected`, `TamperCleared`;
- cobranças: `TariffUpdated`, `BillCreated`, `BillPaid`, `BillCancelled`;
- pausa: `Paused`, `Unpaused`.

Cada evento, erro e função pública está documentado com NatSpec em [`src/EnergyRegistry.sol`](src/EnergyRegistry.sol).

Esses eventos são a base para indexação, monitoramento e auditoria externa.

## Testes

Arquivos: [test/EnergyRegistry.t.sol](test/EnergyRegistry.t.sol) (regras do contrato, testes positivos e negativos, incluindo um fuzz) e [test/DemoScenario.t.sol](test/DemoScenario.t.sol) (valida o cenário de `Seed.s.sol`).

`EnergyRegistry.t.sol` testa:

- cadastro e consulta de medidor;
- firmware autorizado e associado;
- permissões administrativas;
- Oracle não autorizado e revogado;
- leitura válida;
- hash canônico;
- sequence duplicado e replay;
- hash inconsistente;
- medidor inativo;
- timestamp futuro inválido;
- tamper latched;
- regressão de `securityVersion`;
- pausa e retomada do contrato;
- associação cliente-medidor, tarifa, criação/duplicidade de cobranças e pagamentos ETH;
- não sobreposição de cobranças (duplicado, parcial, abrangente, contido, adjacência, fora de ordem, medidores distintos, troca de tarifa/cliente, estado inalterado e fuzz);
- cancelamento de cobrança (só owner, inexistente, paga, duplo cancelamento, motivo vazio, cancelada não paga, evento com motivo, histórico preservado, refaturamento do mesmo intervalo, vizinhas continuam bloqueando, maior índice cobrado recalculado e fuzz de criar/cancelar/pagar contra um modelo das cobranças ativas);
- contador de energia não decrescente e resumo de consumo por leitura;
- período de envio, firmware em execução e consentimento do cliente (propostas, aprovação, recusa, atualização de segurança após o aviso).

## Comandos

O projeto usa apenas `forge-std`, já presente em `lib/forge-std`.

### Compilar, testar e formatar

```shell
forge build
forge test
forge test -vvv
forge fmt
```

O CI executa `forge fmt --check`, `forge build --sizes` e `forge test -vvv` (Foundry `v1.8.5`).

### Blockchain local

```shell
anvil
```

### Deploy local

Em outro terminal, usando uma conta desbloqueada pelo Anvil:

```shell
export ANVIL_ADMIN_ADDRESS=0x... # endereço público desbloqueado pelo Anvil
forge script script/Deploy.s.sol:DeployScript \
    --rpc-url http://127.0.0.1:8545 \
    --sender "$ANVIL_ADMIN_ADDRESS" \
    --unlocked \
    --slow \
    --broadcast
```

Arquivo: [script/Deploy.s.sol](script/Deploy.s.sol)

O script implanta `EnergyRegistry`. Para a demonstração local, `Seed.s.sol` configura dados de exemplo; não execute seed em rede pública.

Para popular uma implantação local vazia, exporte `ENERGY_REGISTRY_ADDRESS` (opcionalmente `DEMO_CLIENT_A_ADDRESS`, `DEMO_CLIENT_B_ADDRESS`, `DEMO_CLIENT_C_ADDRESS`; padrão: contas Anvil 1–3) e execute:

```shell
forge script script/Seed.s.sol:SeedScript \
    --rpc-url http://127.0.0.1:8545 \
    --sender "$ANVIL_ADMIN_ADDRESS" \
    --unlocked \
    --slow \
    --broadcast
```

`ANVIL_ADMIN_ADDRESS` deve ser a conta administrativa desbloqueada pelo Anvil. Nenhuma private key é necessária no script ou no app.

## Limitações conhecidas

O contrato valida autorização do Oracle, identidade provisionada, sequence/timestamp, firmware associado, dados e hashes on-chain; ele não comprova a origem física ou precisão metrológica dos valores. Assinaturas Ed25519 e autenticação mTLS são verificadas pelo serviço Oracle, não pelo contrato. O firmware atual ainda não tem calibração física validada nem sensor físico de tamper. Secure Boot está preparado no build, mas não ativado no dispositivo. Consulte os guias do firmware, Oracle e OTA para as limitações desses componentes.

## Próximos passos

1. Validar e documentar calibração dos sensores com instrumento de referência.
2. Integrar detecção física de tamper.
3. Avaliar ativação de Secure Boot e Flash Encryption em hardware dedicado.
4. Autenticar criptograficamente imagens OTA e definir política de anti-rollback/recuperação.
5. Avaliar persistência, backup e recuperação do ambiente de demonstração.

## Especificação completa

Visão atual do sistema: [README principal](../README.md). Material de concepção e evolução acadêmica: [arquitetura do TCC](../docs/tcc/arquitetura_foundry.md). Para operação, consulte os READMEs de Oracle, OTA e firmware.

## Licença

Ainda não definida para este projeto.
