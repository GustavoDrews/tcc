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
| OTA Server | Distribuir firmware assinado via HTTPS |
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
    bool active;
    uint256 registeredAt;
    uint256 firmwareVersion;
    bool tamperDetected;
    uint256 lastSequence;
    uint256 lastTimestamp;
}
```

Cadastro começa com o medidor ativo, mas sem firmware associado. Uma leitura só é aceita quando o medidor está ativo e possui firmware autorizado.

Funções principais:

```solidity
registerMeter(bytes32 deviceId, bytes32 deviceIdentity)
activateMeter(uint256 meterId)
deactivateMeter(uint256 meterId)
setDeviceIdentity(uint256 meterId, bytes32 deviceIdentity)
getMeter(uint256 meterId)
customerForMeter(uint256 meterId)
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
}
```

Fluxo administrativo:

```text
registerFirmware(version, hash, securityVersion, description) -> authorizeFirmware
  medidor sem cliente: setMeterFirmware / setMeterReportInterval (aplica direto)
  medidor com cliente: proposeMeterFirmware / proposeMeterReportInterval -> cliente approve*/reject*
                       segurança (nível maior): não recusável; enforceMeterFirmware por qualquer conta após 7 dias
```

O consentimento do cliente é imposto pelo contrato: com cliente associado, as funções diretas revertem com `CustomerConsentRequired`, e só `customerForMeter[meterId]` decide (`NotMeterCustomer`). Propostas: `getFirmwareProposal`, `getIntervalProposal`; constantes `SECURITY_UPDATE_NOTICE` (7 dias) e `MAX_DESCRIPTION_LENGTH` (160 bytes). Detalhes: [`docs/ota-remoto.md`](../docs/ota-remoto.md#21-governança-e-consentimento-do-cliente).

O `foundry.toml` liga o otimizador padrão do solc (`optimizer_runs = 200`). Ele não altera o código-fonte e mantém o bytecode (~15 KB) longe do limite EIP-170 de 24.576 bytes.

Uma versão revogada não pode ser usada para novas leituras. O histórico fica preservado em `getFirmwareVersions()`.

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
approveMeterFirmware / rejectMeterFirmware(uint256 meterId)       // cliente do medidor
approveMeterReportInterval / rejectMeterReportInterval(uint256 meterId) // cliente do medidor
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
- `dataHash` não corresponde ao payload.

O limite de timestamp futuro é `MAX_FUTURE_TIMESTAMP_SKEW`, atualmente cinco minutos. A validação de idade absoluta deve ser feita também pelo Oracle, pois o contrato não conhece o relógio real do dispositivo.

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

Mensagem repetida ou retrocedida é rejeitada. O Oracle também deve manter controle de mensagens recebidas, mas essa camada não substitui a validação do contrato.

## Tamper

Tamper é persistido no estado do medidor. A primeira leitura com `tamperDetected = true` emite:

```solidity
TamperDetected(uint256 indexed meterId, uint256 timestamp)
```

Depois disso, leituras com `tamperDetected = false` são rejeitadas. O sensor físico do lacre ainda não faz parte deste repositório.

## Cobranças e pagamento em ETH

`setMeterCustomer(meterId, customer)` associa a carteira do cliente pelo administrador. `setTariff(weiPerWh)` define uma tarifa global inteira em wei/Wh. Cada cobrança registra o cliente e congela a tarifa vigente, além dos índices/timestamps das leituras, consumo Wh, valor wei, vencimento e estado/timestamps de pagamento.

`createBill(meterId, startReadingIndex, endReadingIndex, dueDate)` calcula consumo diretamente das leituras existentes (`energia final - energia inicial`). O índice final deve ser posterior ao inicial, o consumo precisa ser positivo e cada par de índices pode ser faturado uma vez por medidor. Períodos com contador decrescente são rejeitados; o acumulador atual da ESP32 pode reiniciar após reboot, então períodos atravessando esse reset não são faturáveis nesta etapa.

`getBill`, `getBillIdsForMeter` e `getBillIdsForCustomer` consultam cobranças. `payBill(billId)` exige a carteira associada e o valor exato; marca como paga e transfere ETH diretamente ao `owner` (distribuidora). Uma falha na transferência reverte a operação. Eventos `CustomerAssigned`, `TariffUpdated`, `BillCreated` e `BillPaid` registram as mudanças.

### Seed local

`script/Seed.s.sol` é exclusivo para Anvil local. Em uma implantação vazia, autoriza temporariamente a carteira administrativa como Oracle, registra firmware e 3 medidores, associa as contas Anvil 1–3 (clientes A, B, C), publica leituras acumulativas e cria 3 cobranças pendentes. Consumo mensal residencial (~130–220 kWh) e tarifas de 81×10⁹ e depois 86×10⁹ wei/Wh, que equivalem a ~R$ 0,98 e ~R$ 1,04/kWh com o ETH a ~R$ 12.100 (out/2026). A referência em R$ é só de demonstração: o contrato guarda wei/Wh, e o equivalente varia com a cotação. `test/DemoScenario.t.sol` valida o cenário. Não usar em rede pública.

## Eventos

O contrato emite eventos para cadastro, ativação e desativação de medidores; alteração de identidade; autorização e revogação de Oracle; registro, autorização e revogação de firmware; associação firmware-medidor; leituras; tamper; associação de cliente; atualização de tarifa; criação e pagamento de cobranças; pause e unpause.

Esses eventos são a base para indexação, monitoramento e auditoria externa.

## Testes

Arquivo: [test/EnergyRegistry.t.sol](test/EnergyRegistry.t.sol)

A suíte testa:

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
- associação cliente-medidor, tarifa, criação/duplicidade de cobranças e pagamentos ETH.

## Comandos

O projeto usa apenas `forge-std`, já presente em `lib/forge-std`.

### Compilar, testar e formatar

```shell
forge build
forge test
forge test -vvv
forge fmt
```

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
