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
- eventos de auditoria;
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
.
├── foundry.toml
├── src/
│   ├── Counter.sol
│   └── EnergyRegistry.sol
├── test/
│   ├── Counter.t.sol
│   └── EnergyRegistry.t.sol
├── script/
│   ├── Counter.s.sol
│   └── Deploy.s.sol
├── lib/forge-std/
└── tcc_arquitetura_completa_foundry.md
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
- pausar e despausar o contrato.

Não existe arquitetura de upgrade, token, NFT, pagamento, DAO ou governança nesta etapa.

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
registerFirmware -> authorizeFirmware -> setMeterFirmware
```

Uma versão revogada não pode ser usada para novas leituras. O histórico fica preservado em `getFirmwareVersions()`.

`securityVersion` não pode diminuir para um medidor. Isso representa a proteção de anti-rollback no registro on-chain. A proteção real de instalação continua sendo responsabilidade do Secure Boot/OTA da ESP32.

Funções principais:

```solidity
registerFirmware(uint256 version, bytes32 firmwareHash, uint256 securityVersion)
authorizeFirmware(uint256 version)
revokeFirmware(uint256 version)
setMeterFirmware(uint256 meterId, uint256 version)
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

## Eventos

O contrato emite eventos para cadastro, ativação e desativação de medidores; alteração de identidade; autorização e revogação de Oracle; registro, autorização e revogação de firmware; associação firmware-medidor; leituras; tamper; pause e unpause.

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
- pausa e retomada do contrato.

Os arquivos `Counter.t.sol` e `Counter.s.sol` continuam sendo testes e script do exemplo padrão criado pelo Foundry.

## Counter: manter ou remover?

`Counter.sol` é um exemplo educacional mínimo do scaffold Foundry. Ele não participa do sistema de energia e não precisa de melhoria para cumprir o TCC.

Foi mantido para preservar a referência original e validar que o ambiente Foundry continua funcionando. Quando o projeto não precisar mais do exemplo, os três arquivos podem ser removidos juntos:

```text
src/Counter.sol
test/Counter.t.sol
script/Counter.s.sol
```

Não é recomendado transformar `Counter` em parte do domínio energético. Isso misturaria código de demonstração com o contrato principal sem benefício técnico.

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

Em outro terminal, usando uma chave privada fornecida pelo Anvil:

```shell
forge script script/Deploy.s.sol:DeployScript \
    --rpc-url http://127.0.0.1:8545 \
    --private-key <ANVIL_PRIVATE_KEY> \
    --broadcast
```

Arquivo: [script/Deploy.s.sol](script/Deploy.s.sol)

O script apenas implanta `EnergyRegistry`. Cadastro de medidores, firmware e Oracle será feito em etapa posterior por script de seed ou pelo Oracle administrativo.

## Estado de validação

Última validação desta etapa:

```text
forge build: sucesso
forge test: 10 testes aprovados, 0 falhas
```

O compilador pode emitir warnings de lint para casts `bytes32` usados nos dados fixos dos testes e para a natureza manipulável de `block.timestamp`. Esses warnings não impedem compilação nem execução.

## Limitações conhecidas

Ainda não implementado:

- assinatura criptográfica da medição pela ESP32;
- verificação de assinatura no Oracle;
- API HTTP/HTTPS;
- Oracle real;
- Secure Boot e Flash Encryption;
- servidor OTA;
- rollback real na ESP32;
- sensor físico de tamper;
- calibração dos sensores;
- deploy em testnet;
- script de seed;
- validação de firmware instalado diretamente pelo dispositivo.

O contrato identifica o Oracle pela carteira que envia a transação. Isso não prova, sozinho, que os valores foram produzidos pela ESP32. A autenticidade do dispositivo será definida na integração, possivelmente com verificação no Oracle e registro da identidade criptográfica no contrato.

## Próximos passos

1. Adicionar script de seed para medidor, firmware e Oracle.
2. Definir protocolo canônico entre ESP32 e Oracle.
3. Implementar autenticação da ESP32 no Oracle.
4. Decidir se a assinatura será verificada somente no Oracle ou também on-chain.
5. Criar Oracle simulado contra Anvil.
6. Adicionar testes de integração.
7. Implementar API e persistência operacional do Oracle.
8. Integrar firmware ESP32 e calibração real.
9. Implementar OTA, Secure Boot, Flash Encryption, rollback e anti-rollback.
10. Integrar hardware futuro de tamper.

## Especificação completa

O documento [tcc_arquitetura_completa_foundry.md](tcc_arquitetura_completa_foundry.md) permanece como fonte de verdade para requisitos funcionais, arquitetura, hardware, OTA, Oracle e evolução do TCC.

## Licença

Ainda não definida para este projeto.
