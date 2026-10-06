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

### Fonte de verdade da identidade

`EnergyRegistry` e a fonte de verdade permanente de `meterId`, `deviceId`, public key Ed25519 e estado ativo. Oracle e intermediario/validador: consulta `getMeter(meterId)` diretamente em cada enrollment/leitura e nao mantem cache ou registry de identidade. `deviceId` apresentado pelo ESP32 e apenas um identificador; autenticidade vem da assinatura Ed25519 verificada com chave on-chain.

`deviceIdentity` e campo administrativo legado, separado da public key Ed25519. Public key zero significa `UNPROVISIONED`; chave nao zero significa `PROVISIONED`. O primeiro provisionamento associa definitivamente meter/device/chave. Alteracao exige processo administrativo futuro; nao ha troca silenciosa.

### Enrollment

Owner cadastra meter e deviceId no contrato e autoriza Oracle. Com Oracle HTTPS em execucao, operador cria token:

```sh
npm run enrollment:create -- --meter-id 1
```

CLI confere meter existente, ativo, nao provisionado e Oracle autorizado. Gera 256 bits aleatorios, exibe o token uma vez e armazena somente SHA-256 do token, meterId e expiração em `services/oracle/data/`, ignorado pelo Git. Validade configuravel por `ORACLE_ENROLLMENT_TOKEN_TTL_SECONDS`, padrao 900 segundos. Novo token para o mesmo meter invalida o anterior.

Operador envia token temporariamente ao ESP32 pelo Serial Monitor com `e:<token>`. Firmware, em estado `UNPROVISIONED`, envia `POST /enrollment` por HTTPS com `deviceId`, `meterId`, publicKey e token, além de assinatura Ed25519 de prova de posse. Transcript assinado é domain-separated (`tcc-enrollment-v1`) e nao altera canonical reading. Private key nunca e enviada. Oracle valida TLS, token/expiração, prova, estado/associacao on-chain, depois chama `provisionDevice`; token e consumido somente apos receipt confirmado. Replay do token e re-enrollment com chave diferente sao rejeitados.

Depois de HTTP 201, firmware limpa token da RAM e persiste `PROVISIONED` em NVS. A private/public key existente permanece igual após reboot. Leituras ficam bloqueadas enquanto `UNPROVISIONED`.

Reset de desenvolvimento requer contrato novo e apagamento deliberado da NVS/flash, juntos. Manter meter provisionado e apagar somente a chave da ESP32 deve resultar em rejeicao.

`devices.json` foi removido; nao ha substituto off-chain permanente. O armazenamento local de enrollment contem apenas tokens temporarios, nao identidade.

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
Oracle reconstrói bytes, calcula digest e verifica public key consultada no `EnergyRegistry` antes de acessar blockchain.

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
