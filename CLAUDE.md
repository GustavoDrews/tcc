# CLAUDE.md

Este arquivo fornece instruções ao Claude Code (claude.ai/code) ao trabalhar com código neste repositório.

Protótipo acadêmico (TCC): um medidor de energia ESP32 assina leituras com Ed25519, um Oracle as valida e as registra no contrato Solidity `EnergyRegistry` no Anvil (chain ID `31337`), e dois dApps React (Client, Distributor) leem/administram o contrato. Docs, comentários e histórico de commits do repositório estão em português (pt-BR); mantenha novos docs no mesmo idioma. Estilo de resposta preferido (de `.github/copilot-instructions.md`): curto e direto, sem enrolação, preservando todo conteúdo técnico; código/comandos/caminhos/mensagens de erro ficam verbatim.

## Objetivo do TCC

**Problema.** Medição de energia é um dado físico: nada na blockchain prova que o sensor está bem instalado, calibrado ou que o dispositivo não foi adulterado (Oracle Problem). O TCC propõe reduzir essa lacuna com um medidor que tem identidade criptográfica própria, comunicação autenticada, firmware rastreável e um registro on-chain auditável.

**Pergunta de pesquisa.** Como integrar dispositivos IoT de monitoramento de consumo de energia elétrica a uma arquitetura baseada em atualização segura de firmware, Oracle e blockchain, garantindo a rastreabilidade das versões de software e a auditabilidade das medições registradas?

**Objetivo geral.** Desenvolver um protótipo de monitoramento de consumo de energia elétrica residencial com ESP32, sensores de tensão e corrente, atualização segura de firmware, Oracle e Smart Contract, possibilitando o registro auditável das medições e da identidade do software executado no dispositivo.

**Objetivos específicos e estado (`v0.23.0`; OTA remoto desde a `v0.20.0`, ver `docs/ota-remoto.md` §7; interface atual do contrato em `docs/contrato-inteligente.md`):**

| # | Objetivo | Estado |
|---|---|---|
| 1 | Aquisição de tensão e corrente com ESP32 (ZMPT101B, ZMCT103C) | Implementado: sensores medindo em `REAL` (medidor 4 na VPS, firmware `1.3.0`) |
| 2 | Processamento: tensão, corrente, potência, FP e energia acumulada | Implementado (`sensor_math.cpp`, contador persistido na NVS) |
| 3 | Calibração com instrumento de referência | Parcial: calibração de bancada (multímetro + lâmpada incandescente de 40 W; corrente −0,8 %, potência −2,9 %), não metrológica; ver `firmware/esp32/README.md` |
| 4 | Atualização remota de firmware (OTA) | Implementado: a distribuidora propõe versão/intervalo no dApp e o cliente aprova no dApp Client (exceção: segurança após 7 dias de aviso); SHA-256 on-chain entregue via Oracle (mTLS); binário sem assinatura |
| 5 | Integridade do firmware (Secure Boot, assinatura) | Parcial: Secure Boot V2 preparado, **não ativo** em eFuse |
| 6 | Rollback e anti-rollback | Implementado: rollback do bootloader se a imagem não alcança o Oracle em 10 min; piso de `securityVersion` no contrato e na NVS (não em eFuse) |
| 7 | Identidade por dispositivo | Implementado (Ed25519 + P-256/mTLS, enrollment com token) |
| 8 | Smart Contract em Solidity | Implementado (`EnergyRegistry.sol`; cancelamento de cobrança não paga, sem estorno) |
| 9 | Testes automatizados com Foundry | Implementado (`contracts/test/EnergyRegistry.t.sol`) |
| 10 | Oracle que recebe, valida e encaminha leituras | Implementado (`services/oracle`) |
| 11 | Hashes de firmware e de medições on-chain | Implementado: `dataHash`, firmware autorizado por medidor, versão e código em execução (`runningFirmwareVersion`/`runningFirmwareHash`: SHA-256 da imagem medido pelo próprio firmware, autodeclarado, sem atestação); código divergente do publicado bloqueia leituras |
| 12 | Tamper/lacre | Parcial: modelo e latch on-chain; detecção **simulada**, sem sensor físico |
| 13 | Avaliação de integridade, auditabilidade e limitações | Em andamento: só reporte resultados com evidência e método documentados |

**Dentro do escopo:** medição, assinatura, Oracle, contrato, dApps Client/Distributor, OTA, leitura consolidada periódica e tarifa/fatura/pagamento em ETH como demonstração. **Fora do escopo / roadmap:** calibração metrológica, sensor físico de tamper, ativação de Secure Boot, Flash Encryption, assinatura do binário OTA + anti-rollback em eFuse, secure element/proteção contra extração física de chaves, blockchain pública ou consenso descentralizado (o Anvil é controlado pelo operador).

`docs/tcc/arquitetura_foundry.md` é a proposta/concepção original, **não** o estado implementado; para comportamento real, prevalecem o código e os READMEs de cada componente.

## Arquitetura do monorepo

```text
ESP32 ──(HTTPS + mTLS, leitura assinada Ed25519)──▶ Oracle ──(tx recordReading)──▶ EnergyRegistry (Anvil)
  │ └─(HTTPS, enrollment c/ token)──▶ Oracle :3002                                       ▲
  ├─(HTTPS + mTLS, /device-config: versão alvo + intervalo)──▶ Oracle :3001
  └──(HTTPS, binário por versão, SHA-256 conferido c/ hash on-chain)──▶ OTA   Client / Distributor ── JSON-RPC ─────┘
                                                    (direto no Anvil local; via RPC Gateway na VPS)
```

| Componente | Pasta | Responsabilidade | Stack |
|---|---|---|---|
| Contrato | `contracts/` | Fonte da verdade: medidores, identidade, Oracles, firmware, leituras, tamper, tarifas, cobranças | Solidity, Foundry (`v1.8.5`), forge-std |
| Oracle | `services/oracle/` | Valida identidade/assinatura/dados e publica `recordReading`; sem registro off-chain | TypeScript, viem 2, Vitest 3, Node 24 |
| Client | `apps/client/` | Portal do Cliente: medidores, consumo, faturas, pagamento, aprovação de atualizações | React 19, Vite 7, TS 5.9, viem |
| Distributor | `apps/distributor/` | Portal da Distribuidora (owner): medidores, catálogo e propostas de firmware, tarifa, faturas | React 19, Vite 7, TS 5.9, viem |
| RPC Gateway | `docker/rpc-gateway/` | Proxy com allowlist de métodos JSON-RPC na VPS | Node (`node --test`) |
| OTA | `services/ota/` | Manifesto + binário de firmware por HTTPS | Python 3.13 (`unittest`) |
| Firmware | `firmware/esp32/` | Medição, assinatura, enrollment, OTA | PlatformIO (`espressif32@7.1.3`), Arduino + ESP-IDF, Unity (nativo) |
| Pacotes | `packages/{abi,config,types,ui}` | ABI versionada, config de rede, tipos, design system dos dApps (`@tcc/*`) | TypeScript / JSON / React |
| Infra | `compose*.yaml`, `docker/`, `.github/workflows/` | Compose local e VPS, Caddy (Cloudflare Tunnel opcional), CI e deploy | Docker Compose, GitHub Actions |

Hardware: ESP32-WROOM-32 (DOIT DevKit V1), ZMPT101B (tensão, `GPIO35`), ZMCT103C (corrente, `GPIO34`). Nunca ligue a rede elétrica direto à ESP32.

Cadência: aquisição a cada 5 s; envio ao Oracle por período (24 h por padrão, `REPORT_INTERVAL_MS`) com o contador cumulativo, mais uma leitura extra imediata em tamper; ou seja, 1 transação por medidor por período.

## Critérios e padrões de engenharia

- **Contrato é a autoridade final.** Oracle e UI validam, mas não substituem as regras on-chain.
- **Consentimento do cliente.** Com cliente associado, firmware e intervalo de envio do medidor só mudam por proposta da distribuidora aprovada pela carteira do cliente (exceção: atualização de segurança, aplicável após 7 dias de aviso público). Oracle e firmware só leem o valor vigente.
- **Legibilidade > otimização.** Contrato extremamente legível e documentado com NatSpec; sem `assembly` nem bit-shifting. Validação exclusivamente com Foundry; testes positivos e negativos para cada regra.
- **Sem ponto flutuante.** Valores em inteiros de mili-unidades (mV, mA, mW, Wh; `powerFactor` × 1000); em TypeScript, `bigint` para valores on-chain, nunca `number`.
- **Escopo enxuto do contrato.** Sem token, NFT ou funcionalidade alheia ao TCC; não armazenar binário de firmware nem dados desnecessários; histórico relevante não é apagado; mudanças importantes emitem eventos.
- **Camadas com responsabilidades separadas.** Firmware mede e assina; Oracle valida e publica; contrato registra e impõe regras; OTA distribui. Nenhum componente assume o papel dos outros.
- **Honestidade acadêmica.** Descreva limitações explicitamente; não apresente roadmap como implementado nem resultado sem evidência e método.
- **Idioma e estilo.** Docs, comentários e commits em pt-BR; respostas curtas e diretas.

## Comandos

Execute a partir do diretório de cada componente. `contracts/lib/forge-std` é um submódulo git (`git submodule update --init --recursive` se estiver faltando).

| Componente | Build / verificação | Testes completos | Teste único |
|---|---|---|---|
| Contratos | `forge fmt --check && forge build --sizes` | `forge test -vvv` | `forge test --match-test test_RecordReadingAndCanonicalHash -vvv` |
| Oracle (`services/oracle`) | `npm run typecheck` / `npm run build` | `npm test` | `npm test -- test/validation.test.ts` |
| Integração Oracle | Anvil efêmero, ex.: `anvil --port 18545` | `ORACLE_RPC_URL=http://127.0.0.1:18545 npm run test:integration` | `... -- -t "publishes normal reading"` |
| Client / Distributor (`apps/*`) | `npm run build` (executa `tsc --noEmit`) | `npm test` | `npx vitest run src/blockchain/config.test.ts` |
| RPC Gateway (`docker/rpc-gateway`) | — | `npm test` (`node --test`) | `node --test server.test.js` |
| OTA (`services/ota`) | — | `python3 test_server.py` | `python3 -m unittest test_server.OtaServerTest.test_download_by_version` |
| Firmware (`firmware/esp32`) | `pio run -e esp32dev` (Secure Boot: `-e esp32dev_secureboot`) | `pio test -e native` | `pio test -e native -f test_sensor_math` |
| Compose | `docker compose -f compose.yaml config -q`; VPS: adicione `-f compose.vps.yaml` | — | — |

- Os testes do Oracle carregam `contracts/out/EnergyRegistry.sol/EnergyRegistry.json`: rode `forge build` em `contracts/` primeiro.
- As suítes de integração nunca aparecem como puladas: `npm test` carrega só os testes unitários; `npm run test:integration` (Oracle, Client, Distributor) carrega só a suíte do Anvil e falha sem um nó. Rode-as contra um Anvil efêmero em outra porta, nunca o nó de dev em 8545 (a suíte do Oracle avança o tempo e alterna o automine; a suíte do Distributor cria uma cobrança). Os frontends precisam de `forge build` (as suítes novas implantam o próprio contrato a partir de `contracts/out`) e de Deploy + Seed: `cd contracts && RPC_URL=http://127.0.0.1:18546 OUTPUT_FILE=/tmp/r.env sh ../docker/scripts/deploy-seed.sh`, depois `VITE_ANVIL_RPC_URL` + `VITE_ENERGY_REGISTRY_ADDRESS`. O CI roda todas elas.
- Após qualquer mudança na interface pública do contrato: `npm run generate --prefix packages/abi` (regenera o `packages/abi/EnergyRegistry.json` versionado), depois atualize chamadas do Oracle, `packages/types`, frontends e protocolo do firmware só onde forem afetados.
- Stack local completa: `cp .env.example .env` depois `./docker/scripts/up.sh` (roda `docker compose down`, recria o Anvil, gera certs de dev, faz deploy + seed do contrato, inicia os serviços).

## Operação e deploy (VPS)

- **Nunca rode** `docker/scripts/vps-up.sh` / `deploy-vps.sh` localmente (`--fresh` apaga o estado da chain). O deploy acontece via `.github/workflows/deploy-vps.yml` em push para `main`, depois que `ci.yml` passa.
- O Foundry está fixado em `v1.8.5` em `compose.yaml` (padrão de `FOUNDRY_VERSION`), `contracts/Dockerfile` e `ci.yml` (`env.FOUNDRY_VERSION`); altere todos juntos. A tag `stable` do Docker está atrasada (`1.5.1`). Arquivos de estado do Anvil não são compatíveis entre versões (o 1.8.5 não carrega os do 1.5.1), então mudar a versão na chain persistente da VPS exige `vps-up.sh --fresh`.
- Um merge para `main` nunca reimplanta o contrato: `vps-decide.sh` mantém qualquer contrato com bytecode e o `owner()` correto, sem comparar bytecode. Uma mudança na interface pública do contrato, portanto, quebra o Oracle/dApps da VPS até a migração deliberada descrita em `docs/leitura-consolidada.md` §7 (isso aconteceu na `v0.16.0`). Sinalize isso antes de fazer merge.
- Na VPS, Client, Distributor e RPC Gateway saem pelo Caddy (`docker/caddy/Caddyfile`, portas 80/443, DNS-only; o Cloudflare Tunnel ficou só como alternativa); Oracle (`:3001`/`:3002`) e OTA (`:3443`) são acessados direto pelos dispositivos. O Anvil não tem porta pública.

## Arquitetura (detalhe)

- **`contracts/src/EnergyRegistry.sol` é a única fonte de verdade**: medidores, chaves públicas Ed25519 de dispositivo, Oracles autorizados, firmware autorizado, sequence/timestamp monotônicos, estado de tamper, leituras, tarifas, cobranças e pagamentos em ETH. `contracts/test/EnergyRegistry.t.sol` define o comportamento esperado; `script/Deploy.s.sol` + `Seed.s.sol` constroem o cenário de demonstração.
- **Oracle** (`services/oracle`, TypeScript + viem) não mantém registro off-chain de dispositivos — lê a identidade do contrato em cada enrollment e leitura. `server.ts` roda dois listeners HTTPS separados (leituras = só mTLS, enrollment = bootstrap autenticado pelo servidor com token de uso único + prova Ed25519 + CSR) e serializa operações por dispositivo. A lógica de validação vive em `validation.ts`, `authentication.ts`, `enrollment*.ts`, `blockchain.ts`. Certificados de cliente são assinados offline (`scripts/sign-client-csr.sh`), não pelo processo do Oracle.
- **Pacotes compartilhados** (`packages/abi`, `config`, `types`) são consumidos como deps `file:` (`@tcc/abi`, etc.) pelo Oracle e pelos dois apps. `packages/types` modela structs do contrato com `bigint` — nunca converta valores on-chain para `number`.
- **Frontends** não têm backend: falam JSON-RPC diretamente com o Anvil (localmente) ou através do RPC Gateway (VPS), com escritas assinadas pela wallet injetada (`eth_sendRawTransaction`). Endereço do contrato/RPC vêm de build args `VITE_*`. Verificações de UI não são autorização — o contrato impõe as regras de owner.
- **OTA** (`services/ota/server.py`) só serve `/firmware/<versão>.bin`; não decide nada. A versão alvo, o SHA-256 e o intervalo de envio vêm do contrato via `POST /device-config` do Oracle; o ESP32 aborta se o hash não coincidir. Versão on-chain = `major*10000 + minor*100 + patch` (firmware, `scripts/publish-firmware.py` e dApp). Detalhes: `docs/ota-remoto.md`.
- **Firmware**: `main.cpp` orquestra o ciclo de medição e a consulta de configuração remota (`syncDeviceConfig`, a cada 5 min); `report_scheduler.*` decide quando enviar (intervalo ajustável on-chain); `identity.*` (Ed25519) e `tls_identity.*` (P-256) persistem identidades separadas na NVS; `sequence_store.*`, `transport.*`, `enrollment_protocol.*`, `ota.*` impõem os gates de envio/enrollment/atualização.

## Invariantes entre componentes

- **Dois hashes distintos**: firmware e Oracle assinam/verificam SHA-256 de texto canônico (campos separados por newline) — implementações pareadas em `firmware/esp32/src/protocol.cpp` e `services/oracle/src/canonical.ts`, especificação em `docs/protocol/esp32-oracle.md`. Separadamente, o `dataHash` on-chain é `keccak256(abi.encode(...))` para `recordReading`. Ordem dos campos, representação decimal e inclusão de `tamperDetected` precisam permanecer idênticas entre as camadas.
- **Duas chaves distintas**: Ed25519 autentica enrollment e conteúdo de leitura; o certificado de cliente ECDSA P-256 autentica o TLS. Nunca misture, imprima, transmita ou regenere private keys.
- A identidade da leitura precisa coincidir em três lugares: URI SAN do mTLS (`urn:tcc:device:<deviceId>`), `deviceId`/`meterId` no JSON e o mapeamento do medidor on-chain. O listener de leituras nunca pode cair para TLS unilateral; nunca use `WiFiClientSecure::setInsecure()`.
- `publicKey == bytes32(0)` significa não provisionado; o provisionamento é único (reset de dev = contrato novo + limpeza da NVS do ESP32).
- Os modos de firmware são gates deliberados: `SENSOR_TEST` nunca assina/envia; `SIMULATION` exercita o protocolo completo; `REAL` só envia quando `calibrationValid` é true (hoje true, após a calibração de bancada). Mantenha os valores ADC brutos separados dos campos calibrados de `Measurement`.
- `tamperDetected` tranca (latch) on-chain (um `false` depois de `true` é rejeitado); sequence e timestamp precisam aumentar estritamente.
- `energyWh` é um contador cumulativo que nunca diminui (firmware persiste na NVS; o contrato rejeita decréscimo via `Meter.lastEnergyWh`). O faturamento cobra `energyWh(final) − energyWh(inicial)` entre duas leituras.

## Postura de segurança (resumo)

| Protegido hoje | Pendente (roadmap) |
|---|---|
| mTLS + assinatura Ed25519 por leitura | Calibração metrológica (hoje só de bancada) |
| Anti-replay (`sequence` persistente e crescente) | Sensor físico de tamper |
| Vínculo on-chain `deviceId` ↔ `meterId` ↔ chave pública | Secure Boot ativo (hoje só preparado) e Flash Encryption |
| Enrollment com token de uso único + prova de posse | OTA assinado (binário sem assinatura; hash entregue via Oracle) e anti-rollback em eFuse |
| OTA só instala binário com SHA-256 = hash on-chain; rollback automático; piso de `securityVersion` | Atestação da versão em execução (hoje autodeclarada) |
| Código em execução (SHA-256 da imagem) on-chain; leituras recusadas se divergir do publicado | Atestação do código (automedição: sem Secure Boot pode mentir; hash ausente não bloqueia) |
| Regras e latch de tamper impostos pelo contrato | Proteção contra extração física das chaves (NVS não é secure element) |
| Reenvio idempotente (timeout não duplica transação) | RPC Gateway sem autenticação (há limite por IP) |

## Segredos e arquivos gerados

Nunca commite `.env`, `.docker/vps.env`, diretórios de cert/chave, dados de token/CSR de enrollment, ou `src/secrets.h`, `src/tls_ca.h`, `src/tls_ota_ca.h` do firmware (use os templates `*.example*`; só certs públicos de CA). O CI falha com arquivos sensíveis versionados e valores parecidos com segredos. `ORACLE_PRIVATE_KEY` localmente é só a conta de dev #0 do Anvil.

## Mapa da documentação

| Documento | Quando consultar |
|---|---|
| `README.md` | Visão geral, execução local, CI/CD, troubleshooting |
| `CONTRIBUTING.md` | Guia de desenvolvimento: padrões, comandos e checklist para componentes críticos |
| `docs/arquitetura.md` | Fluxos implementados com diagramas Mermaid (enrollment, leitura, OTA, cobrança) e máquinas de estados |
| `docs/seguranca.md` | Postura de segurança, achados da auditoria (B1–B9) e pendências |
| `docs/resumo-projeto.md` | Material de estudo: eletricidade, medição, segurança, OTA, faturamento |
| `docs/estudo-consumo-familias.md` | Estudo de caso: um mês de três famílias (baixo, moderado, alto consumo): transações, gás medido, taxas de rede, comunicação e escala |
| `docs/estudo-familia-l2-chain-propria.md` | Projeção de uma família em L2 pública versus chain própria da distribuidora: custo, escala, confiança e âncora pública |
| `docs/apresentacao-orientador.md` | Resumo curto para o orientador: funcionalidades existentes e a ameaça de segurança que cada uma trata |
| `docs/tcc/arquitetura_foundry.md` | Concepção original e especificação funcional do contrato (proposta, não estado) |
| `docs/protocol/esp32-oracle.md` | Protocolo e serialização canônica ESP32 ↔ Oracle |
| `docs/leitura-consolidada.md` | Leitura periódica (`v0.16.0`), migração da VPS |
| `docs/contrato-inteligente.md` | Revisão do `EnergyRegistry`: papéis, armazenamento, fluxos, invariantes e limitações |
| `docs/ota-remoto.md` | OTA controlado on-chain pelo dApp, rollback, anti-rollback, demonstração e limitações |
| `contracts/README.md`, `services/oracle/README.md`, `firmware/esp32/README.md`, `services/ota/README.md` | Detalhes por componente |
| `apps/client/README.md`, `apps/distributor/README.md`, `packages/*/README.md` | dApps e pacotes compartilhados |
| `docker/README.md`, `docker/rpc-gateway/README.md` | Compose, certificados, VPS, Cloudflare Tunnel, RPC Gateway |

## Diretrizes de Arquitetura (Projeto Acadêmico/TCC)
- O código do smart contract deve ser extremamente legível, simples e bem documentado utilizando o padrão NatSpec.
- Priorize a estabilidade e a segurança lógica. **NÃO** aplique otimizações extremas de gas (como blocos `assembly` ou bit-shifting) que prejudiquem a clareza e a explicação do código.
- Para a validação, utilize exclusivamente a infraestrutura do Foundry.
