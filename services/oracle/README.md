# Oracle

Serviço backend que recebe leituras via mTLS obrigatório e as publica no contrato `EnergyRegistry` existente. O enrollment inicial usa um listener HTTPS de bootstrap separado.

Fluxo:

```text
HTTPS + mTLS POST /readings -> identidade on-chain -> Ed25519 -> viem -> EnergyRegistry
HTTPS + mTLS POST /device-config -> versão alvo, SHA-256 e intervalo lidos do contrato; reportRunningFirmware(versão, hash da imagem) se algum mudou
HTTPS POST /enrollment (bootstrap) -> token + prova Ed25519 + CSR TLS
```

O serviço verifica assinaturas Ed25519 de dispositivos ESP32 registrados antes de contatar o contrato.
Não armazena nada em banco de dados e não distribui binários: `/device-config` só repassa ao ESP32 a configuração que a distribuidora gravou no contrato (protocolo em [`docs/protocol/esp32-oracle.md`](../../docs/protocol/esp32-oracle.md#configuração-remota-post-device-config), fluxo em [`docs/ota-remoto.md`](../../docs/ota-remoto.md)).

## Requisitos

- Node.js 24 ou versão moderna compatível
- npm
- Foundry (`forge` e `anvil`)
- Uma wallet de Oracle autorizada e financiada com gas nativo

O serviço usa a ABI gerada em `packages/abi`. O contrato Solidity continua sendo a fonte de verdade.

## Instalação

A partir deste diretório:

```sh
npm install
```

## Configuração

Copie `.env.example` para `.env` e defina:

```dotenv
ORACLE_RPC_URL=http://127.0.0.1:8545
ORACLE_PRIVATE_KEY=0x...
ENERGY_REGISTRY_ADDRESS=0x...
ORACLE_PORT=3001
ORACLE_ENROLLMENT_PORT=3002
ORACLE_BIND_HOST=0.0.0.0
TLS_CERT_PATH=./certs/server.crt
TLS_KEY_PATH=./certs/server.key
TLS_CLIENT_CA_PATH=./certs/client-ca.crt
ORACLE_ENROLLMENT_TOKEN_PATH=./data/enrollment-tokens.json
ORACLE_ENROLLMENT_TOKEN_TTL_SECONDS=900
ORACLE_ENROLLMENT_CSR_DIR=./data/client-csrs
# Opcional: quanto tempo a requisição espera pelo recibo antes de responder 504 (a transação é mantida).
ORACLE_TRANSACTION_TIMEOUT_MS=30000
```

| Variável | Obrigatória | Padrão | Uso |
|---|---|---|---|
| `ORACLE_RPC_URL` | sim | — | JSON-RPC do nó (Anvil) |
| `ORACLE_PRIVATE_KEY` | sim | — | Chave da carteira do Oracle (32 bytes hex com `0x`); precisa estar em `authorizedOracles` |
| `ENERGY_REGISTRY_ADDRESS` | sim | — | Endereço do contrato |
| `ORACLE_PORT` | não | `3001` | Listener mTLS (`/readings`, `/device-config`) |
| `ORACLE_ENROLLMENT_PORT` | não | `3002` | Listener HTTPS de enrollment; precisa diferir de `ORACLE_PORT` |
| `ORACLE_BIND_HOST` | não | `0.0.0.0` | Interface de bind dos dois listeners |
| `TLS_CERT_PATH` / `TLS_KEY_PATH` | sim | — | Certificado e chave do servidor (Server CA) |
| `TLS_CLIENT_CA_PATH` | sim | — | Client CA pública usada para validar o mTLS |
| `ORACLE_ENROLLMENT_TOKEN_PATH` | não | `./data/enrollment-tokens.json` | Arquivo de hashes de tokens |
| `ORACLE_ENROLLMENT_TOKEN_TTL_SECONDS` | não | `900` | Validade dos tokens |
| `ORACLE_ENROLLMENT_CSR_DIR` | não | `./data/client-csrs` | Onde os CSRs recebidos são gravados |
| `ORACLE_TRANSACTION_TIMEOUT_MS` | não | `30000` | Espera pelo recibo antes de responder 504 |

A validação está em `loadConfig` (`src/blockchain.ts`); um valor inválido aborta a inicialização com o nome da variável.

`ORACLE_PRIVATE_KEY` nunca é logada ou retornada. O endereço da wallet é impresso na inicialização.

### Fonte de verdade da identidade

`EnergyRegistry` é a fonte de verdade permanente para `meterId`, `deviceId`, `publicKey` Ed25519 e status ativo. O owner registra um ID de medidor/dispositivo; um Oracle autorizado grava sua primeira chave pública usando `provisionDevice`. O Oracle lê o medidor atual diretamente do contrato em cada enrollment e leitura. Ele não mantém registro ou cache de identidade.

`deviceIdentity` é um campo administrativo existente e não é a chave pública Ed25519. No contrato, `publicKey == bytes32(0)` significa `UNPROVISIONED`; uma chave diferente de zero significa `PROVISIONED`. O provisionamento é imutável por esta interface. Para mudar a identidade em desenvolvimento, implante um contrato novo e faça o enrollment de uma identidade de dispositivo nova.

Tokens de enrollment são credenciais temporárias de bootstrap, não um registro de dispositivos. A CLI armazena somente hashes SHA-256 do token, IDs de medidor e timestamps de expiração em `services/oracle/data/enrollment-tokens.json`; o diretório é ignorado pelo Git. A validade padrão é 900 segundos. Criar um novo token para um medidor invalida o token pendente anterior. O token é removido após a confirmação da transação de provisionamento on-chain.

Campos numéricos da leitura podem ser inteiros seguros em JSON ou strings decimais. Strings decimais são recomendadas para valores que podem exceder o intervalo seguro de inteiros do JavaScript.

Formato do `deviceId` (`DEVICE_ID_PATTERN` em `src/validation.ts`): 1 a 32 caracteres ASCII entre letras, dígitos, `.`, `_` e `-`, começando por letra ou dígito. O mesmo formato vale no enrollment, no corpo das leituras e no URI SAN `urn:tcc:device:<deviceId>` do certificado; um ID fora dele é recusado com 422 já no enrollment, sem consumir o token nem enviar transação.

A requisição inclui `meterId`; o Oracle verifica que o `deviceId` apresentado corresponde ao valor `bytes32` on-chain do medidor. Um device ID é um rótulo, não um autenticador: leituras só são aceitas quando sua assinatura Ed25519 verifica contra a chave pública on-chain e o medidor está ativo e provisionado.

`ORACLE_PORT` é o listener de leituras e exige um certificado de cliente confiável em cada conexão. `ORACLE_ENROLLMENT_PORT` é um listener HTTPS de bootstrap distinto, autenticado pelo servidor, restrito a `/enrollment`; ele não aceita leituras. Use valores de porta distintos.

O Oracle apresenta o certificado existente assinado pela Server CA. Seu SAN precisa corresponder a todo endereço do ESP32; se o IP da LAN mudar, regenere com um novo valor de `CERT_SAN`. O ESP32 confia na Server CA. O Oracle confia somente na Client CA pública separada em `TLS_CLIENT_CA_PATH`.

Gere uma CA local e certificado de servidor com OpenSSL:

```sh
CERT_SAN='IP:192.168.0.110,DNS:oracle.local' ./scripts/generate-dev-certs.sh
```

O script se recusa a sobrescrever certificados existentes. A Server CA e as private keys do servidor continuam ignoradas pelo Git. Copie apenas o `certs/ca.crt` público para a trust anchor do firmware. Gere a Client CA uma única vez em uma workstation de administrador:

```sh
CLIENT_CA_OUTPUT_DIR="$HOME/.local/share/tcc-client-ca" npm run tls:client-ca
install -m 644 "$HOME/.local/share/tcc-client-ca/client-ca.crt" ./certs/client-ca.crt
```

A private key da Client CA fica em `$HOME/.local/share/tcc-client-ca` na workstation de administrador; nunca a copie para o runtime do Oracle, firmware, contrato ou Git. Copie apenas o `client-ca.crt` público para o runtime do Oracle.

## Fluxo local com Anvil

Inicie o Anvil em um terminal:

```sh
anvil
```

Use a private key do owner impressa pelo Anvil para o deploy e chamadas administrativas. A partir de `contracts/`, faça o deploy do contrato sem alterações:

```sh
forge script script/Deploy.s.sol \
  --broadcast \
  --rpc-url http://127.0.0.1:8545 \
  --private-key "$ANVIL_OWNER_KEY"
```

Defina o endereço implantado em `ENERGY_REGISTRY_ADDRESS`. Defina a private key do Oracle como uma conta Anvil diferente, financiada. Imprima o endereço dela com:

```sh
cast wallet address --private-key "$ORACLE_PRIVATE_KEY"
```

O owner precisa autorizar esse endereço. O owner também precisa registrar um medidor e configurar o firmware autorizado antes que leituras possam ser registradas. Use exatamente o device ID esperado pelo firmware:

```sh
cast send "$ENERGY_REGISTRY_ADDRESS" \
  "authorizeOracle(address)" "$ORACLE_ADDRESS" \
  --private-key "$ANVIL_OWNER_KEY" --rpc-url http://127.0.0.1:8545

cast send "$ENERGY_REGISTRY_ADDRESS" \
  "registerMeter(bytes32,bytes32)" \
  "$(cast format-bytes32-string ESP-001)" "$(cast format-bytes32-string identity-001)" \
  --private-key "$ANVIL_OWNER_KEY" --rpc-url http://127.0.0.1:8545

# Versão 10000 = 1.0.0 (major * 10000 + minor * 100 + patch), o FIRMWARE_VERSION padrão do ESP32.
# O hash precisa ser o SHA-256 do .bin para que o OTA aceite a imagem; para só publicar leituras,
# qualquer valor não nulo serve, porque o dispositivo já está na versão alvo e não baixa nada.
FIRMWARE_SHA256=0x$(sha256sum ../../firmware/esp32/.pio/build/esp32dev/firmware.bin | cut -d' ' -f1)
cast send "$ENERGY_REGISTRY_ADDRESS" \
  "registerFirmware(uint256,bytes32,uint256,string)" 10000 "$FIRMWARE_SHA256" 1 "Versao inicial" \
  --private-key "$ANVIL_OWNER_KEY" --rpc-url http://127.0.0.1:8545

cast send "$ENERGY_REGISTRY_ADDRESS" \
  "authorizeFirmware(uint256)" 10000 \
  --private-key "$ANVIL_OWNER_KEY" --rpc-url http://127.0.0.1:8545

cast send "$ENERGY_REGISTRY_ADDRESS" \
  "setMeterFirmware(uint256,uint256)" 1 10000 \
  --private-key "$ANVIL_OWNER_KEY" --rpc-url http://127.0.0.1:8545
```

Na stack Docker (`./docker/scripts/up.sh`) esse cadastro já é feito por `Deploy.s.sol` + `Seed.s.sol`; os comandos acima servem para um contrato vazio.

Depois inicie o serviço:

```sh
cp .env.example .env
# edite o .env com o endereço implantado e as chaves
npm run dev
```

Os logs esperados de inicialização incluem o endereço de bind HTTPS, a wallet do Oracle e o endereço do contrato — nunca private keys.

### Fazer enrollment de um ESP32

Com os dois listeners do Oracle em execução e sua conta autorizada, crie um token de uso único:

```sh
npm run enrollment:create -- --meter-id 1
```

O comando rejeita medidores inexistentes, inativos ou já provisionados. Ele imprime um token de 256 bits uma única vez. No Serial Monitor do ESP32, envie `e:<token>` seguido de Enter. O ESP32 cria e persiste sua private key TLS P-256 separada, gera um CSR com `CN=<deviceId>` e URI SAN `urn:tcc:device:<deviceId>`, depois envia CSR, `deviceId`, `meterId`, chave pública Ed25519, token e prova pelo listener HTTPS de bootstrap. Nenhuma das duas private keys é enviada. A prova de enrollment Ed25519 usa a versão de transcript `tcc-enrollment-v2` e inclui o SHA-256 exato do CSR. O Oracle verifica token, assinatura/SAN do CSR, identidade on-chain e prova, depois provisiona o Ed25519 on-chain e armazena o CSR público em `data/client-csrs/` (ignorado pelo Git) com permissões restritivas.

Assine o CSR offline na workstation de administrador, não no runtime do Oracle:

```sh
CLIENT_CA_DIR="$HOME/.local/share/tcc-client-ca" npm run tls:sign-client-csr -- ./data/client-csrs/meter-1.csr ESP-001 /tmp/ESP-001.crt
```

O assinador verifica a autoassinatura do CSR e o URI SAN exato, emite um certificado clientAuth com a Client CA e imprime um comando de importação `c:<certificado-base64>`. Envie esse comando de certificado público no Serial Monitor. O firmware confere se a chave pública do certificado corresponde à sua private key TLS persistida e se o CN corresponde ao device ID configurado, então armazena o certificado e `TLS_PROVISIONED` na NVS. O servidor exige a identidade do URI SAN em toda requisição de leitura.

Se o enrollment on-chain foi concluído mas a emissão/importação do certificado falhou, gere um token substituto sem alterar a identidade Ed25519 on-chain:

```sh
npm run enrollment:create -- --meter-id 1 --tls-only
```

Envie `e:<token>` novamente. O Oracle exige a mesma chave pública Ed25519 on-chain e uma nova prova de CSR válida; nenhuma segunda transação `provisionDevice` ocorre. O certificado de cliente nunca é usado no bootstrap de enrollment.

Use um contrato de desenvolvimento recém-implantado e a NVS do ESP32 deliberadamente apagada para resetar um protótipo. Os dois lados precisam ser resetados juntos; limpar a chave do dispositivo mantendo seu registro on-chain faz o enrollment com a nova chave falhar corretamente. Não existe operação de reset de identidade em produção.

## Enviar leitura

```sh
# TEST_CLIENT_KEY pertence a um cliente de teste administrativo separado, nunca ao ESP32.
curl --cacert ./certs/ca.crt --cert "$TEST_CLIENT_CERT" --key "$TEST_CLIENT_KEY" \
  -i -X POST https://127.0.0.1:3001/readings \
  -H 'Content-Type: application/json' \
  -d '{
    "meterId": 1,
    "deviceId": "ESP-001",
    "sequence": 1,
    "timestamp": 1791234567,
    "voltageMv": 220000,
    "currentMa": 1250,
    "activePowerMw": 270000,
    "energyWh": 12543,
    "powerFactor": 981,
    "tamperDetected": false,
    "signature": "0x<64-byte Ed25519 signature>"
  }'
```

O Oracle reconstrói os bytes canônicos, aplica hash SHA-256, verifica a assinatura e então calcula o
data hash `keccak256(abi.encode(...))` do contrato. Requisições com dispositivos desconhecidos, campos
alterados, assinaturas inválidas ou sequences reutilizadas são rejeitadas antes do envio à blockchain.

A resposta de sucesso é HTTP 201:

```json
{
  "success": true,
  "status": "recorded",
  "transactionHash": "0x...",
  "deviceId": "ESP-001",
  "sequence": "1"
}
```

Reenviar exatamente a leitura que já é a última confirmada (mesmo medidor, `sequence` e `dataHash`) retorna HTTP 200 com `"status": "already-recorded"` e `"transactionHash": null`, sem uma nova transação. Este é o único conflito tratado como sucesso; o Oracle relê `getMeter`/`getLatestReading` on-chain antes de responder, então isso também vale após um restart do Oracle.

| Status | Significado | Ação do dispositivo |
|---|---|---|
| 201 / 200 | Confirmado on-chain | concluído |
| 502 / 504 | Resultado desconhecido (erro de RPC, recibo não visto dentro de `ORACLE_TRANSACTION_TIMEOUT_MS`); a transação ainda pode ser minerada | reenviar o mesmo payload |
| 409 | Leitura diferente com a mesma `sequence`, `sequence` atrás do estado confirmado, timestamp não crescente, `energyWh` decrescente | descartar o payload |
| 422 | Erro de identidade/assinatura/validação ou revert do contrato (nome do erro em `error`) | descartar o payload |

Falha de RPC ou de rede ao ler o medidor (`getMeter`/`meterForDeviceId`) responde 502, como qualquer outra falha transitória; 422 fica para o que o próprio contrato responde (revert, como `InvalidMeter`) e para dispositivo não registrado (`meterForDeviceId == 0`).

### Códigos por rota

| Rota (listener) | Sucesso | Erros |
|---|---|---|
| `POST /readings` (mTLS, `ORACLE_PORT`) | 201 `recorded`, 200 `already-recorded` | 409, 422, 502, 504 (tabela acima); 400 para erro não classificado |
| `POST /device-config` (mTLS, `ORACLE_PORT`) | 200 com `targetFirmware`, `reportIntervalSeconds` e `tamperDetected` (latch on-chain) | 422 (corpo inválido, dispositivo desconhecido ou não provisionado); 502 em falha de RPC |
| `POST /enrollment` (HTTPS, `ORACLE_ENROLLMENT_PORT`) | 201 `provisioned: true` | 400 sem TLS, 401 token inválido/expirado/usado, 409 chave diferente já provisionada, 422 validação ou medidor inexistente, 502 em falha de RPC |
| Qualquer outra rota ou método | — | 404 |

Toda resposta de erro tem o formato `{"success": false, "error": "<mensagem>"}`; as mensagens ficam em inglês porque são asseridas pelos testes e citadas neste guia. Erros de validação e rejeições 4xx trazem a mensagem própria do Oracle; falhas 5xx (exceto o 504 de confirmação) e erros inesperados respondem com texto fixo (`blockchain unavailable, retry later`, `internal Oracle error`, `unexpected request error`), e o detalhe (por exemplo, a mensagem do viem com a URL do RPC) fica só no log `[Oracle] Request failed: …`.
Enquanto uma transação enviada ainda está pendente, um reenvio da mesma leitura espera por essa transação em vez de transmitir outra (por processo, melhor esforço; a correção vem da releitura on-chain). Protocolo completo: [`docs/protocol/esp32-oracle.md`](../../docs/protocol/esp32-oracle.md#respostas-do-oracle-e-reenvio).

O timestamp precisa ser maior que o timestamp anterior do medidor e no máximo cinco minutos adiante do timestamp da chain. `powerFactor` precisa estar entre 0 e 1000.

## Verificar on-chain

```sh
cast call "$ENERGY_REGISTRY_ADDRESS" \
  "getLatestReading(uint256)" 1 \
  --rpc-url http://127.0.0.1:8545

cast logs --rpc-url http://127.0.0.1:8545 \
  --address "$ENERGY_REGISTRY_ADDRESS" \
  'ReadingRecorded(uint256,uint256,uint256,bytes32,bool)'
```

A leitura retornada precisa conter os valores enviados. `ReadingRecorded` contém o ID do medidor, sequence, timestamp, `dataHash` (`keccak256(abi.encode(...))` dos campos, distinto do SHA-256 do texto canônico assinado pelo dispositivo) e estado de tamper.

## Testes

Os testes unitários rodam sem blockchain (validação, Ed25519, enrollment e `test/reconciliation.test.ts`, que injeta um cliente viem falso para cobrir timeouts de recibo, retries enquanto uma transação está pendente, uma transação descartada pelo nó, conflitos de sequence e classificação de revert):

```sh
npm test
```

`npm test` nunca carrega a suíte do Anvil. A suíte de integração usa um RPC Anvil real, implanta `EnergyRegistry`, configura medidores e firmware, inicia listeners separados de bootstrap e mTLS com CAs efêmeras distintas, verifica o enrollment por CSR, casos de rejeição de certificado de cliente, reenrollment TLS-only, depois verifica recibos/eventos/hash da leitura:

```sh
cd ../../contracts && forge build && cd ../services/oracle
anvil --port 18545 --silent &
ORACLE_RPC_URL=http://127.0.0.1:18545 npm run test:integration
```

Use um Anvil dedicado e efêmero: a suíte avança o tempo da chain e desliga o automine para produzir um timeout de confirmação real. Ela falha (nunca pula) quando o nó está inacessível. Usa as duas primeiras private keys padrão do Anvil e não modifica os arquivos-fonte do contrato. O CI a executa em `.github/workflows/ci.yml`.

A suíte também verifica certificados de cliente ausentes, não confiáveis, expirados, de dispositivo desconhecido e com identidade malformada; divergência de identidade no payload; Ed25519 inválido; token expirado/reutilizado; substituição de chave; rejeição de bootstrap HTTP simples; comportamento de sequence e tamper. Leituras sem certificado de cliente confiável falham durante o TLS antes de o HTTP alcançar a rota.

Cenário de resumo periódico (medidor `ESP-004`): cinco resumos diários com exatamente uma transação de Oracle cada e conservação exata de energia em `EnergySummaryRecorded`; um reenvio exato confirmado com 200 por uma instância nova do Oracle; reenvios mais antigos/conflitantes rejeitados com 409; contador decrescente rejeitado antes de qualquer transação; um timeout real de recibo (automine desligado) respondido com 504 duas vezes com uma única transação no mempool, depois 200 ao ser minerada; uma leitura de tamper imediata no meio do período com o latch mantido depois; firmware revogado rejeitado com 422; e uma cobrança criada a partir de dois snapshots diários.

Configuração remota (`/device-config`): configuração servida a partir do contrato, `reportRunningFirmware` enviado só quando a versão ou o hash da imagem (`runningFirmwareSha256`, opcional) mudam; hash divergente faz o contrato recusar leituras (422) até um relato que confira, e hash ausente vira "não informado" (o nonce do Oracle não muda na repetição), build não registrado não gravado, alvo revogado nunca oferecido, `tamperDetected` do latch on-chain (antes e depois de `clearTamper`, com leitura `false` aceita após a regularização), corpo inválido e certificado de dispositivo desconhecido rejeitados com 422. A resposta não espera a transação (teste com automine desligado). Leitura aceita depois de a chain ficar ociosa além da tolerância de timestamp: a simulação usa o bloco `pending`, porque um Anvil sem blocos novos mantém em `latest` o timestamp antigo.

## Troubleshooting

- `Missing required configuration`: confira os nomes no `.env` e o diretório do comando de start.
- `EnergyRegistry has no bytecode`: o endereço de deploy está errado ou pertence a outra rede.
- `Oracle wallet ... is not authorized`: chame `authorizeOracle` pelo owner do contrato.
- `meter is inactive` ou `meter has no firmware configured`: ative o medidor e complete o registro/autorização/associação de firmware.
- `InvalidMeter()`: use um `meterId` existente.
- `SequenceNotIncreasing()` ou `TimestampInvalid()`: envie valores de sequence e timestamp estritamente crescentes.
- `energy counter decreased` / `EnergyCounterDecreased()`: o contador do dispositivo está abaixo de `Meter.lastEnergyWh` on-chain (por exemplo, NVS do dispositivo restaurada de um backup antigo).
- `transaction confirmation timed out`: não é uma falha; reenvie a mesma leitura. Ajuste `ORACLE_TRANSACTION_TIMEOUT_MS` (padrão `30000`) para redes mais lentas.
- `PowerFactorInvalid()`: use um valor de 0 a 1000.
- `DataHashMismatch()`: o serviço calcula o hash; confira se os campos da requisição correspondem à ABI e às unidades do contrato.

## Modelo TLS e limitações

O TLS autentica o servidor Oracle e protege confidencialidade/integridade de transporte. O mTLS adicionalmente autentica a chave TLS do ESP32 contra a Client CA. O URI SAN do certificado mapeia para `deviceId`; o Oracle resolve esse ID em `EnergyRegistry`, exige um medidor ativo/provisionado, confere a identidade do payload e então verifica independentemente o Ed25519 contra a chave pública de aplicação on-chain. As verificações de sequence e tamper permanecem inalteradas.

Server CA e Client CA são domínios de confiança separados. O runtime do Oracle recebe apenas o certificado público da Client CA; sua private key fica com o assinador administrativo. A private key TLS é distinta da Ed25519 e persiste na NVS do ESP32. A NVS não é protegida por hardware: extração física de qualquer private key do dispositivo, firmware malicioso, Secure Boot ativo, Flash Encryption, assinatura do binário OTA e anti-rollback em eFuse, secure element, revogação de certificados de cliente (não há CRL), rotação automatizada e PKI industrial permanecem fora do escopo. O mTLS não protege chaves em repouso.

Outras limitações conhecidas desta implementação (detalhes em [`docs/seguranca.md`](../../docs/seguranca.md)): mensagens de erro, inclusive do viem, voltam ao cliente; `/device-config` mantém o lock do dispositivo enquanto aguarda o recibo de `reportRunningFirmware`; o lock por dispositivo vale apenas dentro de um processo (uma única instância do Oracle).
