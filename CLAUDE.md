# CLAUDE.md

Este arquivo fornece instruções ao Claude Code (claude.ai/code) ao trabalhar com código neste repositório.

Prototype acadêmico (TCC): um medidor de energia ESP32 assina leituras com Ed25519, um Oracle as valida e as registra no contrato Solidity `EnergyRegistry` no Anvil (chain ID `31337`), e dois dApps React (Client, Distributor) leem/administram o contrato. Docs, comentários e histórico de commits do repositório estão em português (pt-BR); mantenha novos docs no mesmo idioma. Estilo de resposta preferido (de `.github/copilot-instructions.md`): curto e direto, sem enrolação, preservando todo conteúdo técnico; código/comandos/caminhos/mensagens de erro ficam verbatim.

## Comandos

Execute a partir do diretório de cada componente. `contracts/lib/forge-std` é um submódulo git (`git submodule update --init --recursive` se estiver faltando).

| Componente | Build / verificação | Testes completos | Teste único |
|---|---|---|---|
| Contratos | `forge fmt --check && forge build --sizes` | `forge test -vvv` | `forge test --match-test test_RecordReadingAndCanonicalHash -vvv` |
| Oracle (`services/oracle`) | `npm run typecheck` / `npm run build` | `npm test` | `npm test -- test/validation.test.ts` |
| Integração Oracle | Anvil efêmero, ex.: `anvil --port 18545` | `ORACLE_RPC_URL=http://127.0.0.1:18545 npm run test:integration` | `... -- -t "publishes normal reading"` |
| Client / Distributor (`apps/*`) | `npm run build` (executa `tsc --noEmit`) | `npm test` | `npx vitest run src/blockchain/config.test.ts` |
| RPC Gateway (`docker/rpc-gateway`) | — | `npm test` (`node --test`) | `node --test server.test.js` |
| OTA (`services/ota`) | — | `python3 test_server.py` | `python3 -m unittest test_server.OtaServerTest.test_manifest_and_download_match` |
| Firmware (`firmware/esp32`) | `pio run -e esp32dev` (Secure Boot: `-e esp32dev_secureboot`) | `pio test -e native` | `pio test -e native -f test_sensor_math` |
| Compose | `docker compose -f compose.yaml config -q`; VPS: adicione `-f compose.vps.yaml` | — | — |

- Os testes do Oracle carregam `contracts/out/EnergyRegistry.sol/EnergyRegistry.json`: rode `forge build` em `contracts/` primeiro.
- As suítes de integração nunca aparecem como puladas: `npm test` carrega só os testes unitários; `npm run test:integration` (Oracle, Client, Distributor) carrega só a suíte do Anvil e falha sem um nó. Rode-as contra um Anvil efêmero em outra porta, nunca o nó de dev em 8545 (a suíte do Oracle avança o tempo e alterna o automine; a suíte do Distributor cria uma cobrança). Os frontends precisam de Deploy + Seed primeiro: `cd contracts && RPC_URL=http://127.0.0.1:18546 OUTPUT_FILE=/tmp/r.env sh ../docker/scripts/deploy-seed.sh`, depois `VITE_ANVIL_RPC_URL` + `VITE_ENERGY_REGISTRY_ADDRESS`. O CI roda todas elas.
- Após qualquer mudança na interface pública do contrato: `npm run generate --prefix packages/abi` (regenera o `packages/abi/EnergyRegistry.json` versionado), depois atualize chamadas do Oracle, `packages/types`, frontends e protocolo do firmware só onde forem afetados.
- Stack local completa: `cp .env.example .env` depois `./docker/scripts/up.sh` (roda `docker compose down`, recria o Anvil, gera certs de dev, faz deploy + seed do contrato, inicia os serviços).
- **Nunca rode** `docker/scripts/vps-up.sh` / `deploy-vps.sh` localmente (`--fresh` apaga o estado da chain). O deploy acontece via `.github/workflows/deploy-vps.yml` em push para `main`, depois que `ci.yml` passa.
- O Foundry está fixado em `v1.8.5` em `compose.yaml` (padrão de `FOUNDRY_VERSION`), `contracts/Dockerfile` e `ci.yml` (`env.FOUNDRY_VERSION`); altere todos juntos. A tag `stable` do Docker está atrasada (`1.5.1`). Arquivos de estado do Anvil não são compatíveis entre versões (o 1.8.5 não carrega os do 1.5.1), então mudar a versão na chain persistente da VPS exige `vps-up.sh --fresh`.
- Um merge para `main` nunca reimplanta o contrato: `vps-decide.sh` mantém qualquer contrato com bytecode e o `owner()` correto, sem comparar bytecode. Uma mudança na interface pública do contrato, portanto, quebra o Oracle/dApps da VPS até a migração deliberada descrita em `docs/leitura-consolidada.md` §7 (isso aconteceu na `v0.16.0`). Sinalize isso antes de fazer merge.

## Arquitetura

- **`contracts/src/EnergyRegistry.sol` é a única fonte de verdade**: medidores, chaves públicas Ed25519 de dispositivo, Oracles autorizados, firmware autorizado, sequence/timestamp monotônicos, estado de tamper, leituras, tarifas, cobranças e pagamentos em ETH. `contracts/test/EnergyRegistry.t.sol` define o comportamento esperado; `script/Deploy.s.sol` + `Seed.s.sol` constroem o cenário de demonstração.
- **Oracle** (`services/oracle`, TypeScript + viem) não mantém registro off-chain de dispositivos — lê a identidade do contrato em cada enrollment e leitura. `server.ts` roda dois listeners HTTPS separados (leituras = só mTLS, enrollment = bootstrap autenticado pelo servidor com token de uso único + prova Ed25519 + CSR) e serializa operações por dispositivo. A lógica de validação vive em `validation.ts`, `authentication.ts`, `enrollment*.ts`, `blockchain.ts`. Certificados de cliente são assinados offline (`scripts/sign-client-csr.sh`), não pelo processo do Oracle.
- **Pacotes compartilhados** (`packages/abi`, `config`, `types`) são consumidos como deps `file:` (`@tcc/abi`, etc.) pelo Oracle e pelos dois apps. `packages/types` modela structs do contrato com `bigint` — nunca converta valores on-chain para `number`.
- **Frontends** não têm backend: falam JSON-RPC diretamente com o Anvil (localmente) ou através do RPC Gateway (VPS), com escritas assinadas pela wallet injetada (`eth_sendRawTransaction`). Endereço do contrato/RPC vêm de build args `VITE_*`. Verificações de UI não são autorização — o contrato impõe as regras de owner.
- **OTA** (`services/ota/server.py`) só serve um manifesto (versão, tamanho, SHA-256) e o binário; é independente do Oracle e do estado de firmware on-chain. `scripts/publish-firmware.py` monta o manifesto a partir do build do ESP32.
- **Firmware**: `main.cpp` orquestra o ciclo de medição; `identity.*` (Ed25519) e `tls_identity.*` (P-256) persistem identidades separadas na NVS; `sequence_store.*`, `transport.*`, `enrollment_protocol.*`, `ota.*` impõem os gates de envio/enrollment/atualização.

## Invariantes entre componentes

- **Dois hashes distintos**: firmware e Oracle assinam/verificam SHA-256 de texto canônico (campos separados por newline) — implementações pareadas em `firmware/esp32/src/protocol.cpp` e `services/oracle/src/canonical.ts`, especificação em `docs/protocol/esp32-oracle.md`. Separadamente, o `dataHash` on-chain é `keccak256(abi.encode(...))` para `recordReading`. Ordem dos campos, representação decimal e inclusão de `tamperDetected` precisam permanecer idênticas entre as camadas.
- **Duas chaves distintas**: Ed25519 autentica enrollment e conteúdo de leitura; o certificado de cliente ECDSA P-256 autentica o TLS. Nunca misture, imprima, transmita ou regenere private keys.
- A identidade da leitura precisa coincidir em três lugares: URI SAN do mTLS (`urn:tcc:device:<deviceId>`), `deviceId`/`meterId` no JSON e o mapeamento do medidor on-chain. O listener de leituras nunca pode cair para TLS unilateral; nunca use `WiFiClientSecure::setInsecure()`.
- `publicKey == bytes32(0)` significa não provisionado; o provisionamento é único (reset de dev = contrato novo + limpeza da NVS do ESP32).
- Os modos de firmware são gates deliberados: `SENSOR_TEST` nunca assina/envia; `SIMULATION` exercita o protocolo completo; `REAL` só envia quando `calibrationValid` é true (atualmente desabilitado). Mantenha os valores ADC brutos separados dos campos calibrados de `Measurement`.
- `tamperDetected` tranca (latch) on-chain (um `false` depois de `true` é rejeitado); sequence e timestamp precisam aumentar estritamente.

## Segredos e arquivos gerados

Nunca commite `.env`, `.docker/vps.env`, diretórios de cert/chave, dados de token/CSR de enrollment, ou `src/secrets.h`, `src/tls_ca.h`, `src/tls_ota_ca.h` do firmware (use os templates `*.example*`; só certs públicos de CA). O CI falha com arquivos sensíveis versionados e valores parecidos com segredos. `ORACLE_PRIVATE_KEY` localmente é só a conta de dev #0 do Anvil.

## Diretrizes de Arquitetura (Projeto Acadêmico/TCC)
- O código do smart contract deve ser extremamente legível, simples e bem documentado utilizando o padrão NatSpec.
- Priorize a estabilidade e a segurança lógica. **NÃO** aplique otimizações extremas de gas (como blocos `assembly` ou bit-shifting) que prejudiquem a clareza e a explicação do código.
- Para a validação, utilize exclusivamente a infraestrutura do Foundry.
