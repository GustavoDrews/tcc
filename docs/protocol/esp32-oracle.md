# Protocolo ESP32 -> Oracle

## Transporte TLS

O endpoint oficial e `POST https://<oracle-host>:<port>/readings`. O Oracle usa certificado TLS
emitido por uma CA local no desenvolvimento; a ESP32 incorpora somente o certificado publico dessa
CA como trust anchor. A ESP32 valida cadeia, validade temporal e SAN do host/IP antes de enviar o
payload. Certificado invalido, CA incorreta, hostname/IP divergente ou horario NTP indisponivel
impedem o POST.

TLS protege confidencialidade, integridade do canal e autenticacao do servidor. Ele nao autentica a
medicao como dispositivo: essa funcao continua sendo de canonical serialization, SHA-256 e Ed25519.

## Identidade

Cada dispositivo possui `deviceId` lógico, `meterId` on-chain e public key Ed25519.
`deviceId` sozinho nunca autentica. Oracle mantém registry local versionada:

```json
{
  "ESP32-001": {
    "meterId": "1",
    "publicKey": "0x<32 bytes hex>"
  }
}
```

Private keys não aparecem no registry.

## Payload

`POST /readings` recebe:

```json
{
  "meterId": 1,
  "deviceId": "ESP32-001",
  "sequence": 15,
  "timestamp": 1791234567,
  "voltageMv": 220000,
  "currentMa": 1000,
  "activePowerMw": 220000000,
  "energyWh": 1,
  "powerFactor": 1000,
  "tamperDetected": false,
  "signature": "0x<64 bytes hex>"
}
```

Campos inteiros também aceitam strings decimais para preservar `uint256`. `powerFactor` varia de 0 a 1000.

## Tamper simulado

Nesta etapa, a ESP32 ainda nao possui sensor fisico de lacre. O estado `tamperDetected` e fornecido
por um simulador controlado pelo Serial Monitor: `t` alterna o estado e `r` mostra o estado atual.
O estado inicial e `false`.

O fluxo completo e:

```text
ESP32
  -> tamperDetected
  -> Measurement
  -> canonical serialization
  -> SHA-256
  -> assinatura Ed25519
  -> Oracle
  -> EnergyRegistry
```

`tamperDetected` faz parte da mesma mensagem assinada e do `dataHash` enviado ao contrato. Alterar
somente esse campo sem gerar nova assinatura invalida a leitura. A simulacao nao representa
deteccao fisica real; futuramente `TamperSimulator` sera substituido por uma fonte fisica, sem
alterar o restante do fluxo.

## Canonical serialization e assinatura

Construir UTF-8 ASCII sem JSON, usando ordem fixa, `\n` entre linhas e sem newline final:

```text
version=1
meterId=<decimal>
deviceId=<ASCII>
sequence=<decimal>
timestamp=<decimal>
voltageMv=<decimal>
currentMa=<decimal>
activePowerMw=<decimal>
energyWh=<decimal>
powerFactor=<decimal>
tamperDetected=<true|false>
```

Calcular `SHA-256(canonicalBytes)`. Assinar o digest com Ed25519. Assinatura é 64 bytes em hexadecimal `0x`.
Oracle reconstrói bytes, calcula digest e verifica public key registrada antes de acessar blockchain.

## Hash on-chain

Depois da autenticação, Oracle calcula `dataHash` exatamente como o contrato:

```text
keccak256(abi.encode(
  meterId, timestamp, voltageMv, currentMa, activePowerMw,
  energyWh, powerFactor, sequence, tamperDetected
))
```

Esse hash não inclui assinatura e não substitui digest SHA-256 assinado.

## Regras

Oracle rejeita assinatura ausente/inválida, public key desconhecida, device/meter incompatível,
payload alterado, sequence repetido ou menor, timestamp não crescente e dados inválidos.
Lock por `deviceId` serializa requisições concorrentes no processo. Contrato permanece autoridade final.

Sucesso: `201`. Erros de payload/autenticação: `422`. Replay detectado antes do contrato: `409`.
Falhas blockchain retornam erro `5xx` conforme camada existente.
