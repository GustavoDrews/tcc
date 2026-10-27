# Protocolo ESP32 -> Oracle

## Transporte TLS e mTLS

Leituras usam `POST https://<oracle-host>:3001/readings` em listener mTLS obrigatório. Enrollment inicial usa `POST https://<oracle-host>:3002/enrollment` em listener bootstrap HTTPS separado, autenticado por token de uso único e prova Ed25519; esse listener não aceita leituras. A ESP32 valida Server CA, validade temporal e SAN do host/IP em ambos os listeners. Oracle exige Client CA válida no listener de leituras. Ausência/invalidez de certificado impede handshake; não há fallback.

TLS autentica Oracle, cifra canal e protege integridade de transporte. mTLS autentica também o certificado TLS do dispositivo. Ed25519 continua autenticando enrollment e conteúdo da medição; certificado TLS não assina leitura e não substitui Ed25519.

ESP32 confia em Server CA. Oracle confia em Client CA separada e consulta `EnergyRegistry` em cada leitura. A chave privada Client CA fica fora do Oracle runtime, em ferramenta administrativa offline. Somente seu certificado público é configuração do Oracle.

## Identidade

### Fonte de verdade da identidade

`EnergyRegistry` e a fonte de verdade permanente de `meterId`, `deviceId`, public key Ed25519 e estado ativo. Oracle e intermediario/validador: consulta `getMeter(meterId)` diretamente em cada enrollment/leitura e nao mantem cache ou registry de identidade. `deviceId` apresentado pelo ESP32 e apenas um identificador; autenticidade vem da assinatura Ed25519 verificada com chave on-chain.

`deviceIdentity` e campo administrativo legado, separado da public key Ed25519. Public key zero significa `UNPROVISIONED`; chave nao zero significa `PROVISIONED`. O primeiro provisionamento associa definitivamente meter/device/chave. Alteracao exige processo administrativo futuro; nao ha troca silenciosa.

Dispositivo mantém identidades distintas: chave Ed25519 para prova/enrollment e assinatura de medição; chave TLS ECDSA P-256 e certificado cliente para handshake mTLS. TLS private key nasce no ESP32, permanece em NVS e nunca é enviada ao Oracle nem incluída no CSR.

### Enrollment

Owner cadastra meter e deviceId no contrato e autoriza Oracle. Com Oracle HTTPS em execucao, operador cria token:

```sh
npm run enrollment:create -- --meter-id 1
```

CLI confere meter existente, ativo, nao provisionado e Oracle autorizado. Gera 256 bits aleatorios, exibe o token uma vez e armazena somente SHA-256 do token, meterId e expiração em `services/oracle/data/`, ignorado pelo Git. Validade configuravel por `ORACLE_ENROLLMENT_TOKEN_TTL_SECONDS`, padrao 900 segundos. Novo token para o mesmo meter invalida o anterior.

Operador envia token temporariamente pelo Serial Monitor com `e:<token>`. Firmware gera CSR local com `CN=<deviceId>` e URI SAN `urn:tcc:device:<deviceId>`. CSR contém chave pública TLS e é assinado pela chave privada TLS. Payload contém CSR, `deviceId`, `meterId`, publicKey Ed25519, token e prova de posse Ed25519 sobre transcript `tcc-enrollment-v2`, incluindo SHA-256 do CSR. Nenhuma private key é enviada. Oracle valida TLS de servidor, token, prova Ed25519, assinatura/formato do CSR, URI SAN e estado/associação on-chain. No primeiro enrollment chama `provisionDevice`; no modo TLS-only exige a mesma chave Ed25519 já registrada e não envia transação de provisionamento.

Oracle salva CSR público temporariamente em `services/oracle/data/client-csrs/`. Administrador assina fora do processo Oracle com `npm run tls:sign-client-csr -- <csr> <deviceId> <certificate.pem>`. Ferramenta valida self-signature e URI SAN antes de emitir certificado `clientAuth` com Client CA. Operador converte apenas certificado público PEM para base64 e envia `c:<base64>` no Serial. Firmware valida correspondência da chave, CN e estado antes de persistir certificado e `TLS_PROVISIONED`.

Se Ed25519 já estiver provisionada e emissão falhar, operador executa `npm run enrollment:create -- --meter-id <id> --tls-only`; token novo permite reenviar CSR e prova com a mesma chave on-chain. Token antigo consumido/rejeitado não pode ser reutilizado.

Depois de HTTP 201 de enrollment, firmware limpa token e persiste `PROVISIONED`; mantém `TLS_UNPROVISIONED` até receber certificado. Após importação, estado persistente vira `TLS_PROVISIONED`. Leituras normais permanecem bloqueadas antes disso. Boots reutilizam ambas as chaves e certificado; não geram chave TLS nova quando existe chave salva.

Reset de desenvolvimento requer contrato novo e apagamento deliberado da NVS/flash, juntos. Manter meter provisionado e apagar somente a chave da ESP32 deve resultar em rejeicao.

`devices.json` foi removido; não existe registry permanente off-chain. Tokens são temporários; CSR público é artefato temporário de emissão, não fonte de identidade. Contrato permanece sem mudança e não registra certificados nesta etapa.

## Leitura com identidade TLS

1. TLS valida Server CA/SAN; handshake exige cadeia de cliente assinada pela Client CA.
2. Oracle extrai único URI SAN e resolve `deviceId` por `meterForDeviceId`/`getMeter` on-chain; exige meter ativo e publicKey Ed25519 provisionada.
3. JSON `deviceId` e `meterId` devem corresponder ao certificado e meter resolvidos. Formato do `deviceId` em todo o protocolo (enrollment, leituras e URI SAN): 1 a 32 caracteres ASCII entre letras, dígitos, `.`, `_` e `-`, começando por letra ou dígito; fora disso, `422`.
4. Oracle verifica assinatura Ed25519, sequence, timestamp, tamper e medição; então envia transaction.

Certificado válido de meter inativo/desconhecido não autoriza leitura. Certificado de `ESP32-001` com payload de `ESP32-002` é rejeitado. Certificado não registrado on-chain também é rejeitado.

## Validacao fisica de mTLS

Resultados de bancada informados para esta etapa:

- **Positivo: PASSOU.** ESP32 verificou o certificado do servidor; Oracle aceitou o certificado cliente; handshake TLS concluiu; leitura retornou HTTP `201`; Oracle validou assinatura Ed25519; evento `ReadingRecorded` foi confirmado on-chain.
- **CA cliente incorreta: PASSOU.** Com CA incorreta configurada no ESP32, handshake mTLS foi rejeitado e nenhum POST HTTP foi observado pelo Oracle.
- Durante parte do teste negativo, ESP32 permaneceu em modo `SIMULATION`. Portanto, contador de leituras on-chain não é evidência isolada de sucesso ou falha nesse teste. Evidência negativa principal é rejeição do handshake antes do POST HTTP.

Esses resultados são testes físicos informados pelo operador; não são resultados produzidos pela suíte automatizada.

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
  "activePowerMw": 220000,
  "energyWh": 5280,
  "powerFactor": 1000,
  "tamperDetected": false,
  "signature": "0x<64 bytes hex>"
}
```

Campos inteiros também aceitam strings decimais para preservar `uint256`. `powerFactor` varia de 0 a 1000.
`energyWh` é o **contador cumulativo** do medidor (Wh inteiros, arredondado para baixo); V, I, P e FP são a última amostra instantânea.

## Cadência: medição, relatório e escrita on-chain

O formato acima não mudou; mudou **quando** ele é enviado. Há três frequências independentes (`src/config.h`):

| Frequência | Configuração | Padrão | Efeito |
|---|---|---|---|
| Aquisição local | `measurementIntervalMs` | 10 s | Atualiza a última amostra e soma `P·Δt` ao contador em RAM. Não envia nada. |
| Checkpoint NVS | `ENERGY_CHECKPOINT_INTERVAL_MS` | 5 min | Persiste o contador em mili-Wh. Perda máxima num reset inesperado = energia de um intervalo. |
| Relatório ao Oracle | `REPORT_INTERVAL_MS` | 24 h | Um `POST /readings` → uma transação `recordReading` por medidor por período. |

**Período.** É um período rolante em tempo de parede (NTP), não um dia de calendário: o relatório vence quando `agora − último relatório confirmado ≥ REPORT_INTERVAL_MS`. O instante do último relatório confirmado fica na NVS, então um reboot não reinicia a contagem. O primeiro relatório de um dispositivo novo sai assim que houver horário válido. Para demonstração: `-D REPORT_INTERVAL_MS=30000`.

**Exceção crítica (tamper).** Na primeira detecção local, o firmware grava `tamperPending=true` na NVS **antes** de qualquer tentativa de rede e envia na hora uma leitura extra com `tamperDetected=true`, sem esperar o período e sem alterar a cadência normal. A pendência só é apagada quando o Oracle confirma (2xx); timeout, erro de rede, 5xx, resposta ilegível, 4xx ou reboot mantêm a pendência e ela é reenviada. Depois de confirmada (`tamperConfirm=true` na NVS), toda leitura seguinte sai com `tamperDetected=true`, mesmo que o simulador local volte a `false` — o contrato nunca aceita `false` depois de `true`. Novas transições locais não geram outra leitura extra.

Persistência do firmware (namespace NVS `energy`): `sequence`, `energyMilliWh`, `lastReportAt`, `tamperPending`, `tamperConfirm`. Antes de cada envio o contador é persistido, para que um reboot nunca deixe o valor local abaixo de um valor já enviado.

## Respostas do Oracle e reenvio

| HTTP | Significado | Firmware |
|---|---|---|
| `201` | Leitura registrada nesta requisição (`status: "recorded"`, `transactionHash`). | Confirmado. |
| `200` | Esta mesma leitura (medidor, `sequence` e `dataHash` idênticos) já é a última confirmada on-chain (`status: "already-recorded"`, `transactionHash: null`). | Confirmado. |
| `502` / `504` | Resultado desconhecido: RPC indisponível ou confirmação sem resposta no prazo (`ORACLE_TRANSACTION_TIMEOUT_MS`). A transação pode ainda ser minerada. | Reenvia **o mesmo payload** (mesma `sequence`) a cada `measurementIntervalMs`. |
| `409` | Conflito: `sequence` já usada por **outra** leitura, `sequence` atrás do estado confirmado, timestamp não crescente ou contador decrescente. | Descarta este payload; após 5 min monta outro (nova `sequence`, dados atuais). |
| `422` | Rejeição definitiva: identidade, assinatura, medidor inativo ou revert do contrato (`FirmwareNotAuthorized`, `TamperAlreadyDetected`, …). | Igual ao `409`. |

Um `409` nunca é tratado como sucesso. O Oracle só responde `200` depois de reler o estado on-chain e conferir o `dataHash`. Um timeout de confirmação também não é tratado como falha: o reenvio do mesmo payload é reconciliado contra o contrato (e, enquanto a transação ainda está no mempool do mesmo processo, o Oracle aguarda a mesma transação em vez de transmitir outra).

## Tamper simulado

Nesta etapa, a ESP32 ainda nao possui sensor fisico de lacre. O estado `tamperDetected` e fornecido
por um simulador controlado pelo Serial Monitor: `t` alterna o estado e `r` mostra o estado atual.
O estado inicial e `false`. O simulador fica em RAM; a notificacao pendente e o latch confirmado
ficam na NVS (ver "Cadência").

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

No contrato, `recordReading` também exige `energyWh >= meter.lastEnergyWh` (`EnergyCounterDecreased`) e emite, além de `ReadingRecorded`, o evento `EnergySummaryRecorded(meterId, sequence, previousEnergyWh, energyWh, consumptionWh, tamperDetected)`. O valor anterior vem do estado on-chain (`Meter.lastEnergyWh`, `0` para o primeiro registro), nunca do dispositivo. O evento é emitido em toda leitura aceita — periódica ou de tamper —, por isso não se chama "diário".

## Configuração remota (`POST /device-config`)

Mesmo listener mTLS de `/readings` (`:3001`). A identidade vem **só** do certificado (URI SAN → `meterForDeviceId`); o corpo carrega apenas o que o dispositivo declara sobre si:

```json
{ "runningFirmwareVersion": 10100, "runningFirmwareSha256": "195e2fd5…e17d" }
```

`runningFirmwareVersion` é `major*10000 + minor*100 + patch` de `FIRMWARE_VERSION` (inteiro positivo; senão `422`).

`runningFirmwareSha256` é o SHA-256 da imagem em execução, lido da flash pelo próprio firmware: 64 hex, sem `0x`, maiúsculas aceitas e normalizadas. É opcional; quando ausente, vai on-chain como `bytes32(0)` ("não informado"), e formato inválido dá `422`.

Medidor não registrado ou não provisionado: `422`.

O Oracle, com o lock do dispositivo:

1. responde `200` com a configuração lida do contrato (sem esperar transação: o timeout HTTP do ESP32 é curto e é esse `200` que confirma uma imagem nova);
2. depois, se a versão ou o hash diferem de `runningFirmwareVersion`/`runningFirmwareHash(meterId)` on-chain, envia `reportRunningFirmware(meterId, versão, hash)` (best effort: falha ou versão não registrada só gera log; o dispositivo repete na próxima consulta). Se o hash divergir do registrado para a versão, o contrato passa a recusar as leituras do medidor (`RunningFirmwareMismatch`, HTTP `422` em `/readings`) até um relato que confira.

Resposta:

```json
{
  "success": true,
  "meterId": "1",
  "targetFirmware": { "version": 10100, "sha256": "<64 hex, sem 0x>", "securityVersion": 1 },
  "reportIntervalSeconds": 0,
  "tamperDetected": false
}
```

`targetFirmware` é `null` se o medidor não tem versão atribuída ou se ela está revogada. `reportIntervalSeconds = 0` mantém o `REPORT_INTERVAL_MS` do build. O ESP32 consulta 30 s após o boot e a cada 5 min. Um `200` confirma uma imagem recém-instalada (cancela o rollback); fora dos limites do contrato (60 s a 7 dias) o intervalo é ignorado. Instala `targetFirmware` só se ela for diferente da atual e `securityVersion` ≥ piso local, e só finaliza se o SHA-256 do binário baixado do OTA for igual a `sha256`. Detalhes: [`docs/ota-remoto.md`](../ota-remoto.md).

`tamperDetected` é o latch on-chain do medidor. Se o firmware tem um tamper já confirmado (`tamperConfirm` na NVS) e recebe `false`, a distribuidora regularizou o medidor (`clearTamper`): ele zera `tamperConfirm` e volta a reportar o estado do sensor local. Uma notificação ainda pendente (`tamperPending`) nunca é apagada, e um campo ausente (Oracle antigo) mantém o latch local.

## Regras

Oracle rejeita certificado ausente/inválido, URI SAN incorreto, dispositivo desconhecido/inativo, assinatura Ed25519 ausente/inválida, public key desconhecida, device/meter incompatível,
payload alterado, sequence repetido ou menor, timestamp não crescente, contador de energia decrescente e dados inválidos.
Lock por `deviceId` serializa requisições concorrentes no processo. Contrato permanece autoridade final.
Códigos de resposta: tabela em "Respostas do Oracle e reenvio".
