# TCC — Medição de energia com ESP32, Oracle e blockchain

**Versão de referência:** `v0.23.0` (interface atual do contrato; ver [`docs/contrato-inteligente.md`](docs/contrato-inteligente.md)). Desde a `v0.20.0`: atualização remota de firmware (OTA) controlada on-chain com consentimento do cliente: propostas de versão e de intervalo de envio, decisão no Portal do Cliente, exceção de segurança com 7 dias de aviso, rollback automático e versão em execução registrada ([`docs/ota-remoto.md`](docs/ota-remoto.md)). A `v0.20.0` **altera a interface pública do `EnergyRegistry`** em relação à `v0.19.0`; ver [§17](#17-implantação-vps-cloudflare-e-cicd) sobre a migração da VPS.

**Tipo de projeto:** protótipo acadêmico (TCC) com ambiente local em Anvil e implantação demonstrativa em VPS. Não é um sistema pronto para produção (ver [§18](#18-limitações-conhecidas) e [§19](#19-considerações-de-segurança)).

## Sumário

1. [Visão geral](#1-visão-geral)
2. [Problema](#2-problema)
3. [Objetivos e escopo](#3-objetivos-e-escopo)
4. [Arquitetura](#4-arquitetura)
5. [Componentes](#5-componentes)
6. [Fluxo dos dados](#6-fluxo-dos-dados)
7. [Tecnologias](#7-tecnologias)
8. [Estrutura do repositório](#8-estrutura-do-repositório)
9. [Pré-requisitos](#9-pré-requisitos)
10. [Instalação e configuração](#10-instalação-e-configuração)
11. [Variáveis de ambiente](#11-variáveis-de-ambiente)
12. [Executar cada serviço](#12-executar-cada-serviço)
13. [Testes](#13-testes)
14. [Builds](#14-builds)
15. [Demonstração local](#15-demonstração-local)
16. [Docker e scripts operacionais](#16-docker-e-scripts-operacionais)
17. [Implantação (VPS, Cloudflare e CI/CD)](#17-implantação-vps-cloudflare-e-cicd)
18. [Limitações conhecidas](#18-limitações-conhecidas)
19. [Considerações de segurança](#19-considerações-de-segurança)
20. [Documentação por componente](#20-documentação-por-componente)

## 1. Visão geral

O projeto investiga como registrar medições de energia de forma verificável usando um medidor baseado em ESP32, um Oracle e um contrato Solidity. A ESP32 coleta ou simula medições a cada 10 s, mantém um contador cumulativo de energia persistido e envia ao Oracle um resumo assinado com Ed25519 por período (24 h por padrão, ajustável on-chain), além de uma leitura imediata quando detecta tamper; assim a escrita on-chain fica em uma transação por medidor por período. O Oracle valida identidade, assinatura e regras da aplicação antes de publicar a transação em `EnergyRegistry`. Os dApps Client (cliente) e Distributor (distribuidora) leem e administram o mesmo contrato por JSON-RPC, sem backend próprio.

A blockchain preserva os dados recebidos e as regras de registro; ela **não** prova que o sensor foi instalado corretamente, que a leitura física está calibrada ou que o dispositivo não foi adulterado. Essas limitações fazem parte do escopo experimental, não são garantias fornecidas pela blockchain.

## 2. Problema

Medição de energia é um dado físico. Nada na blockchain, por si só, prova que o sensor está bem instalado e calibrado ou que o dispositivo não foi adulterado (*Oracle Problem*). O TCC propõe reduzir essa lacuna com um medidor que tem identidade criptográfica própria, comunicação autenticada, firmware rastreável e um registro on-chain auditável.

**Pergunta de pesquisa.** Como integrar dispositivos IoT de monitoramento de consumo de energia elétrica a uma arquitetura baseada em atualização segura de firmware, Oracle e blockchain, garantindo a rastreabilidade das versões de software e a auditabilidade das medições registradas?

## 3. Objetivos e escopo

**Objetivo geral.** Desenvolver um protótipo de monitoramento de consumo de energia elétrica residencial com ESP32, sensores de tensão e corrente, atualização segura de firmware, Oracle e Smart Contract, possibilitando o registro auditável das medições e da identidade do software executado no dispositivo.

| # | Objetivo específico | Estado na `v0.23.0` |
|---|---|---|
| 1 | Aquisição de tensão e corrente com ESP32 (ZMPT101B, ZMCT103C) | Implementado: sensores medindo em `REAL` (medidor 4 na VPS, firmware `1.3.0`) |
| 2 | Processamento: tensão, corrente, potência, FP e energia acumulada | Implementado (`sensor_math.cpp`, contador persistido na NVS) |
| 3 | Calibração com instrumento de referência | Parcial: calibração de bancada (multímetro + lâmpada incandescente de 40 W; corrente −0,8 %, potência −2,9 %), não metrológica; ver `firmware/esp32/README.md` |
| 4 | Atualização remota de firmware (OTA) | Implementado: proposta da distribuidora e aprovação do cliente on-chain; SHA-256 on-chain entregue via Oracle; binário sem assinatura |
| 5 | Integridade do firmware (Secure Boot, assinatura) | Parcial: Secure Boot V2 preparado, **não ativo** em eFuse |
| 6 | Rollback e anti-rollback | Implementado: rollback do bootloader se a imagem não alcança o Oracle em 10 min; piso de `securityVersion` no contrato e na NVS (não em eFuse) |
| 7 | Identidade por dispositivo | Implementado (Ed25519 + P-256/mTLS, enrollment com token) |
| 8 | Smart Contract em Solidity | Implementado (`EnergyRegistry.sol`) |
| 9 | Testes automatizados com Foundry | Implementado (`contracts/test/`) |
| 10 | Oracle que recebe, valida e encaminha leituras | Implementado (`services/oracle`) |
| 11 | Hashes de firmware e de medições on-chain | Implementado: `dataHash`, firmware autorizado por medidor, versão e código (SHA-256 da imagem) em execução; divergência do código bloqueia leituras (automedição autodeclarada, sem atestação) |
| 12 | Tamper/lacre | Parcial: modelo e latch on-chain; detecção **simulada**, sem sensor físico |
| 13 | Avaliação de integridade, auditabilidade e limitações | Em andamento: só são reportados resultados com evidência e método documentados |

**Dentro do escopo:** medição, assinatura, Oracle, contrato, dApps Client/Distributor, OTA, leitura consolidada periódica e tarifa/fatura/pagamento em ETH como demonstração.

**Fora do escopo (roadmap):** calibração metrológica, sensor físico de tamper, ativação de Secure Boot, Flash Encryption, assinatura do binário OTA e anti-rollback em eFuse, secure element/proteção contra extração física de chaves, blockchain pública ou consenso descentralizado (o Anvil é controlado pelo operador).

## 4. Arquitetura

```mermaid
flowchart LR
  subgraph Dispositivo
    ESP32[ESP32<br/>medição + assinatura]
  end
  subgraph Serviços
    Oracle[Oracle<br/>:3001 mTLS / :3002 enrollment]
    OTA[OTA<br/>:3443 HTTPS]
  end
  subgraph Blockchain
    Registry[EnergyRegistry<br/>no Anvil, chain 31337]
  end
  subgraph Navegador
    Client[dApp Client]
    Distributor[dApp Distributor]
    Wallet[Carteira EIP-1193]
  end
  ESP32 -->|POST /readings, /device-config<br/>HTTPS + mTLS| Oracle
  ESP32 -->|POST /enrollment<br/>HTTPS + token| Oracle
  ESP32 -->|GET /firmware/versão.bin| OTA
  Oracle -->|recordReading, provisionDevice,<br/>reportRunningFirmware| Registry
  Client -->|JSON-RPC leitura| Registry
  Distributor -->|JSON-RPC leitura| Registry
  Wallet -->|eth_sendRawTransaction| Registry
```

**Local:** os dApps falam direto com o Anvil em `http://127.0.0.1:8545`. **VPS:** os dApps e o RPC entram pelo Caddy da VPS (HTTPS com Let's Encrypt, registros DNS-only); o navegador nunca acessa o Anvil diretamente, só o [RPC Gateway](docker/rpc-gateway/README.md), que filtra os métodos JSON-RPC. Oracle e OTA são acessados diretamente pelos dispositivos:

```text
Internet -> Caddy (VPS :443)
  ├── client.<domínio>      -> Client
  ├── distributor.<domínio> -> Distributor
  └── rpc.<domínio>         -> RPC Gateway -> Anvil (sem porta pública)

ESP32 -> oracle.<domínio>:3001 (leituras e configuração, mTLS)
ESP32 -> oracle.<domínio>:3002 (bootstrap de enrollment, HTTPS)
ESP32 -> ota.<domínio>:3443   (binários de firmware, HTTPS)
```

Diagramas de sequência (enrollment, leitura, configuração remota/OTA/rollback, cobrança e pagamento) e máquinas de estados: [`docs/arquitetura.md`](docs/arquitetura.md).

## 5. Componentes

| Componente | Pasta | Responsabilidade e limites |
|---|---|---|
| `EnergyRegistry` | `contracts/` | Autoridade final: medidores, identidade Ed25519, Oracles, firmware, leituras, tamper, tarifas, cobranças e pagamentos. Não lê sensores nem armazena binários. |
| Oracle | `services/oracle/` | Recebe leituras e consulta de configuração por mTLS e enrollment por listener HTTPS separado; lê a identidade no contrato a cada requisição, verifica certificados/assinaturas e envia transações via viem. Não mantém registro off-chain. |
| OTA | `services/ota/` | Servidor Python (biblioteca padrão) que distribui `/firmware/<versão>.bin` por HTTPS. Não decide nada: versão alvo e SHA-256 vêm do contrato. |
| Firmware ESP32 | `firmware/esp32/` | Medição e modos, identidades Ed25519 e TLS P-256 separadas, sequence persistente, protocolo canônico, comunicação com o Oracle e cliente OTA com rollback. |
| Client | `apps/client/` | Portal do Cliente: medidores, consumo mensal, faturas, pagamento com a carteira, segunda via/recibo e aprovação de atualizações. |
| Distributor | `apps/distributor/` | Portal da Distribuidora (owner): medidores, catálogo e propostas de firmware/intervalo, tarifa e faturamento em lote. |
| Pacotes `@tcc/*` | `packages/` | `abi` (ABI versionada), `config` (rede), `types` (structs do contrato) e `ui` (design system dos dApps). |
| RPC Gateway | `docker/rpc-gateway/` | Proxy com allowlist de métodos JSON-RPC na VPS. |
| Infraestrutura | `compose*.yaml`, `docker/`, `.github/workflows/` | Compose local e VPS, Caddy (Cloudflare Tunnel opcional), CI e deploy. |

## 6. Fluxo dos dados

1. **Enrollment (uma vez por dispositivo).** O operador gera um token de uso único no Oracle (`npm run enrollment:create`). A ESP32 envia chave pública Ed25519, prova de posse e CSR P-256 para `POST /enrollment` (porta 3002). O Oracle confere o token e o vínculo `meterId`↔`deviceId` on-chain e chama `provisionDevice`. O certificado de cliente é assinado offline e importado pela serial.
2. **Aquisição.** A cada 10 s a ESP32 mede (ou simula) e acumula energia; o contador é gravado na NVS a cada 5 min.
3. **Envio periódico.** Ao fim do período (ou imediatamente em tamper), a ESP32 reserva uma `sequence`, monta o texto canônico, assina o SHA-256 com Ed25519 e faz `POST /readings` por mTLS.
4. **Validação no Oracle.** O `deviceId` vem do URI SAN do certificado e precisa coincidir com o JSON e com o registro on-chain; a assinatura é verificada com a chave pública lida do contrato; o Oracle calcula `dataHash = keccak256(abi.encode(...))` e envia `recordReading`.
5. **Regras on-chain.** O contrato exige Oracle autorizado, medidor ativo, firmware alvo autorizado, `sequence` e `timestamp` crescentes, contador não decrescente, latch de tamper e `dataHash` coerente; emite `ReadingRecorded` e `EnergySummaryRecorded`.
6. **Resposta e reenvio.** 201/200 encerra; 502/504 faz a ESP32 reenviar o mesmo payload (o Oracle reconcilia com o estado on-chain sem duplicar transação); 409/422 descarta o payload.
7. **Configuração remota e OTA.** A cada 5 min a ESP32 chama `POST /device-config`; o Oracle devolve versão alvo, SHA-256 e período de envio lidos do contrato e registra a versão em execução. Se a versão alvo difere, a ESP32 baixa o binário do OTA e só instala se o SHA-256 coincidir.
8. **dApps.** O Distributor emite cobranças entre duas leituras (`createBill`) e pode cancelar uma ainda não paga (`cancelBill`, com motivo, sem estorno) para refaturar o período; o Client paga em ETH (`payBill`), e o valor vai direto ao owner. Ambos leem o contrato por JSON-RPC; as escritas são assinadas pela carteira.

Protocolo completo: [`docs/protocol/esp32-oracle.md`](docs/protocol/esp32-oracle.md). Leitura consolidada: [`docs/leitura-consolidada.md`](docs/leitura-consolidada.md). OTA: [`docs/ota-remoto.md`](docs/ota-remoto.md).

## 7. Tecnologias

| Camada | Tecnologia | Justificativa |
|---|---|---|
| Contrato | Solidity `^0.8.13`, Foundry `v1.8.5` (forge-std) | Testes, fuzz, scripts e Anvil na mesma ferramenta; validação exclusivamente com Foundry, como exigido no TCC |
| Nó EVM | Anvil (chain ID `31337`) | Ambiente controlado e reproduzível para a demonstração; não é rede pública |
| Oracle | Node.js 24, TypeScript, viem 2, Vitest 3 | Tipagem forte com `bigint` para valores on-chain; `node:crypto` para Ed25519 e mTLS nativos |
| dApps | React 19, Vite 7, TypeScript 5.9, viem | SPAs estáticas sem backend; escrita assinada pela carteira injetada |
| OTA | Python 3.13 (biblioteca padrão, `unittest`) | Servidor mínimo sem dependências; não participa da decisão de instalação |
| Firmware | PlatformIO (`espressif32@7.1.3`), Arduino + ESP-IDF, Unity | Ecossistema do ESP32 com testes nativos da lógica pura e build Secure Boot V2 preparado |
| Criptografia do dispositivo | Ed25519 (`rweather/Crypto`), ECDSA P-256 (mbedTLS) | Ed25519 é compatível entre ESP32 e Node para assinar conteúdo; P-256 é suportado pelo mbedTLS para mTLS |
| Infraestrutura | Docker Compose, Caddy, GitHub Actions | Mesmo Compose local e na VPS (override), dApps e RPC publicados pelo Caddy com HTTPS (Cloudflare Tunnel opcional, profile `tunnel`) e CI que roda todas as suítes |

## 8. Estrutura do repositório

```text
.
├── .github/workflows/  # ci.yml (todas as suítes) e deploy-vps.yml
├── apps/
│   ├── client/         # dApp do cliente
│   └── distributor/    # dApp da distribuidora
├── contracts/          # EnergyRegistry.sol, scripts Deploy/Seed, testes Foundry e forge-std (submódulo)
├── docker/             # RPC Gateway, nginx dos dApps, scripts operacionais e guia do Compose
├── docs/               # Arquitetura, segurança, protocolo, OTA, leitura consolidada e material do TCC
├── firmware/esp32/     # Firmware PlatformIO, testes nativos e guia de hardware
├── packages/           # @tcc/abi, @tcc/config, @tcc/types e @tcc/ui
├── services/
│   ├── oracle/         # Serviço TypeScript, enrollment, validação e testes
│   └── ota/            # Servidor Python, publicação de firmware e testes
├── compose.yaml        # Ambiente local
├── compose.vps.yaml    # Override da VPS
└── CONTRIBUTING.md     # Guia de desenvolvimento
```

## 9. Pré-requisitos

- **Ambiente local com Docker:** Git com submódulos, Docker Engine e Docker Compose v2. O Compose constrói os serviços e os contratos; Node.js, Foundry e Python no host não são necessários para o fluxo Docker.
- **Desenvolvimento e testes por componente:** Node.js 24 e npm (Client, Distributor, Oracle, RPC Gateway); Foundry `v1.8.5` (contratos e Anvil); Python 3 (OTA); PlatformIO CLI `6.2.0` ou extensão PlatformIO (firmware); `openssl` (enrollment do Oracle).
- **Carteira:** navegador com MetaMask ou carteira EIP-1193 compatível.
- **Firmware físico:** ESP32-WROOM-32 (DOIT ESP32 DEVKIT V1), sensores condicionados ZMPT101B e ZMCT103C, alimentação e isolamento elétrico apropriados. **Nunca conecte a tensão de rede diretamente à ESP32.**
- **VPS:** Docker/Compose, DNS/firewall (80, 443, 3001, 3002, 3443) e os secrets do GitHub Environment `production`. Nenhum valor secreto deve ser copiado para este repositório.

## 10. Instalação e configuração

```sh
git clone --recurse-submodules https://github.com/GustavoDrews/tcc.git
cd tcc
cp .env.example .env
```

Se o clone foi feito sem submódulos: `git submodule update --init --recursive`. No ambiente local, `ORACLE_PRIVATE_KEY` deve ser a chave de desenvolvimento da conta #0 do Anvil (pública, só para a chain local). Nunca use uma chave de produção. Detalhes de serviços, certificados e carteira: [`docker/README.md`](docker/README.md).

## 11. Variáveis de ambiente

Arquivo `.env` na raiz (modelo: [`.env.example`](.env.example); nunca versionado):

| Variável | Onde | Uso |
|---|---|---|
| `ORACLE_PRIVATE_KEY` | local e VPS | Carteira do Oracle. Local: conta #0 do Anvil. VPS: conta #0 derivada de `ANVIL_MNEMONIC` |
| `PUBLISH_HOST` | opcional | Interface onde Oracle/OTA (e, localmente, os dApps) são publicados; `0.0.0.0` na VPS |
| `BROWSER_RPC_URL` | opcional | RPC embutido no build dos dApps (`http://127.0.0.1:8545` local; `https://rpc.<domínio>` na VPS) |
| `FOUNDRY_VERSION` | opcional | Versão do Foundry (padrão `v1.8.5`, igual ao CI) |
| `ANVIL_MNEMONIC` | VPS | Mnemonic própria do Anvil da VPS; vazio localmente |
| `CLOUDFLARE_TUNNEL_TOKEN`, `COMPOSE_PROFILES=tunnel` | VPS, opcional | Tunnel Cloudflare (alternativa ao Caddy, desligado por padrão) |
| `PUBLIC_DOMAIN`, `CLOUDFLARED_VERSION` | VPS, opcional | Domínio base dos hostnames e versão do `cloudflared` |

Definidas pelos scripts, não pelo `.env`: `ENERGY_REGISTRY_ADDRESS` (lido de `.docker/local.env` após o Deploy + Seed), `HOST_UID`/`HOST_GID`, `CERT_SAN_ORACLE`/`CERT_SAN_OTA` (com padrões no `compose.yaml`).

Variáveis por componente:

- **Oracle:** tabela completa em [`services/oracle/README.md`](services/oracle/README.md#configuração).
- **OTA:** `OTA_PORT`, `OTA_BIND_HOST`, `OTA_CERT_DIR`, `OTA_FIRMWARE_DIR`.
- **dApps (build):** `VITE_ANVIL_RPC_URL`, `VITE_ENERGY_REGISTRY_ADDRESS`.
- **RPC Gateway:** `UPSTREAM_RPC_URL`, `ALLOWED_ORIGINS`, `PORT`.
- **Firmware:** `src/secrets.h`, a partir do template, e flags `-D`.

## 12. Executar cada serviço

**Stack completa (recomendado):**

```sh
./docker/scripts/up.sh
```

O script executa `docker compose down`, recria o Anvil local do zero, gera certificados de desenvolvimento, faz Deploy + Seed do contrato e sobe os serviços com healthchecks. **Não use esse script na VPS.**

| Serviço local | URL/porta |
|---|---|
| Client | <http://127.0.0.1:5173> |
| Distributor | <http://127.0.0.1:5174> |
| Anvil RPC | <http://127.0.0.1:8545> |
| Oracle (leituras e configuração, mTLS) | `https://127.0.0.1:3001` |
| Oracle (enrollment, HTTPS) | `https://127.0.0.1:3002/enrollment` |
| OTA | <https://127.0.0.1:3443> |

**Componentes isolados:**

| Componente | Comando | Guia |
|---|---|---|
| Contrato (Anvil + Deploy) | `anvil` e `forge script script/Deploy.s.sol ...` | [`contracts/README.md`](contracts/README.md#comandos) |
| Oracle | `cd services/oracle && npm ci && npm run dev` (exige `.env` e certificados) | [`services/oracle/README.md`](services/oracle/README.md) |
| OTA | `cd services/ota && python3 server.py` | [`services/ota/README.md`](services/ota/README.md) |
| Client | `cd apps/client && npm ci && npm run dev` | [`apps/client/README.md`](apps/client/README.md) |
| Distributor | `cd apps/distributor && npm ci && npm run dev` | [`apps/distributor/README.md`](apps/distributor/README.md) |
| RPC Gateway | `cd docker/rpc-gateway && npm start` | [`docker/rpc-gateway/README.md`](docker/rpc-gateway/README.md) |
| Firmware | `cd firmware/esp32 && pio run -e esp32dev -t upload` | [`firmware/esp32/README.md`](firmware/esp32/README.md) |

## 13. Testes

Execute a partir do diretório de cada componente:

| Área | Comando |
|---|---|
| Contratos | `cd contracts && forge fmt --check && forge build --sizes && forge test -vvv` |
| Oracle (unitários) | `cd services/oracle && npm ci && npm run typecheck && npm test` (exige `forge build` antes) |
| Oracle (integração) | `anvil --port 18545 &` e `ORACLE_RPC_URL=http://127.0.0.1:18545 npm run test:integration` |
| Client / Distributor (unitários) | `cd apps/<app> && npm ci && npm test` (inclui os testes de `packages/ui`) |
| Client / Distributor (integração) | Anvil efêmero, `forge build`, Deploy + Seed (`cd contracts && RPC_URL=http://127.0.0.1:18546 OUTPUT_FILE=/tmp/r.env sh ../docker/scripts/deploy-seed.sh`), depois `VITE_ANVIL_RPC_URL=... VITE_ENERGY_REGISTRY_ADDRESS=... npm run test:integration`, com um Anvil por app |
| RPC Gateway | `cd docker/rpc-gateway && npm test` |
| OTA | `cd services/ota && python3 test_server.py` |
| Firmware | `cd firmware/esp32 && pio test -e native` |
| Decisão de deploy da VPS | `./docker/scripts/test-vps-decide.sh` (Anvil próprio na porta 18599, sem Docker) |
| Compose | `docker compose -f compose.yaml config -q`; VPS: adicione `-f compose.vps.yaml` (exige as variáveis da VPS, ou placeholders como no CI) |

- As suítes de integração nunca aparecem como "puladas": `npm test` só carrega os unitários e `npm run test:integration` falha se não houver nó.
- **Nunca rode as suítes de integração contra o Anvil da stack em 8545.** A suíte do Oracle avança o tempo e desliga o automine; a do Distributor cria uma cobrança e a do Client paga a fatura #13.
- O CI (`.github/workflows/ci.yml`) roda todas essas suítes, publica relatório JUnit e o log do Anvil, constrói as imagens Docker e verifica arquivos sensíveis.
- Testes com hardware, Tunnel real e VPS são manuais. Roteiros: [`docs/leitura-consolidada.md`](docs/leitura-consolidada.md) e [`docs/ota-remoto.md`](docs/ota-remoto.md#9-teste-em-hardware-2026-10-19).

## 14. Builds

| Artefato | Comando |
|---|---|
| Contrato | `cd contracts && forge build --sizes` (bytecode ~15 KB, abaixo do limite EIP-170) |
| ABI versionada | `npm run generate --prefix packages/abi` (após mudança de interface do contrato) |
| Oracle | `cd services/oracle && npm run build` |
| Client / Distributor | `cd apps/<app> && npm run build` (executa `tsc --noEmit` e `vite build`) |
| Firmware | `cd firmware/esp32 && pio run -e esp32dev`; Secure Boot (exige chave local): `pio run -e esp32dev_secureboot` |
| Binário OTA publicável | `services/ota/scripts/publish-firmware.py <major.minor.patch>` |
| Imagens Docker | `docker compose -f compose.yaml -f compose.vps.yaml build client distributor oracle ota rpc-gateway` |

## 15. Demonstração local

1. `cp .env.example .env`, preencha `ORACLE_PRIVATE_KEY` com a chave da conta #0 do Anvil e rode `./docker/scripts/up.sh`.
2. Na MetaMask, adicione a rede local: RPC `http://127.0.0.1:8545`, chain ID `31337`, moeda `ETH`. Importe só contas de desenvolvimento do Anvil.
3. O Seed cria o cenário: conta #0 = distribuidora (owner); contas #1, #2 e #3 = clientes A, B e C; 3 medidores com leituras mensais; 12 faturas pagas, 3 pendentes (ids 13 a 15) e propostas de atualização pendentes (firmware 1.1.0 e período de 12 h para o cliente A; atualização de segurança 1.2.0 para o cliente B). Detalhes: [`contracts/README.md`](contracts/README.md#seed-local).
4. **Portal da Distribuidora** (<http://127.0.0.1:5174>, conta #0): medidores, catálogo de firmware, tarifa em R$/kWh e faturamento em lote (o medidor 3 tem um período sem fatura).
5. **Portal do Cliente** (<http://127.0.0.1:5173>, contas #1–#3): consumo mensal, segunda via e pagamento da fatura com o ETH exato; na página **Atualizações**, aprovar ou recusar as propostas.
6. **ESP32 (opcional):** enrollment, envio de leituras e OTA conforme [`firmware/esp32/README.md`](firmware/esp32/README.md) e [`docs/ota-remoto.md`](docs/ota-remoto.md#5-demonstração).

## 16. Docker e scripts operacionais

| Script (`docker/scripts/`) | Uso |
|---|---|
| `up.sh` | Stack local completa (recria o Anvil, certificados, Deploy + Seed, serviços). **Só local** |
| `deploy-seed.sh` | Deploy + Seed num RPC informado (`RPC_URL`, `OUTPUT_FILE`); usado pelo `up.sh`, pelo CI e pelos testes |
| `gen-certs.sh` | Certificados de desenvolvimento do Oracle e do OTA |
| `anvil-entrypoint.sh` | Inicialização do Anvil (mnemonic e estado persistido) |
| `vps-up.sh`, `vps-decide.sh`, `deploy-vps.sh` | Operação na VPS. **Nunca execute localmente**: `--fresh` apaga o estado da chain |
| `test-vps-decide.sh` | Testa a decisão de Deploy/Seed do `vps-up.sh` contra um Anvil local efêmero |

Compose, certificados, persistência, firewall e troubleshooting: [`docker/README.md`](docker/README.md).

## 17. Implantação (VPS, Cloudflare e CI/CD)

- O override de produção é `compose.vps.yaml`. O deploy acontece pelo `.github/workflows/deploy-vps.yml` em push para `main`, depois que o `ci.yml` passa, com o Environment `production` protegido, SSH com `known_hosts` conferido e smoke tests externos (chain ID, bloqueio de `eth_accounts`/`anvil_mine`, dApps respondendo 200).
- Secrets `VPS_HOST`, `VPS_USER`, `VPS_SSH_PRIVATE_KEY` e `VPS_KNOWN_HOSTS` ficam no GitHub Environment. Mnemonic do Anvil, chave do Oracle e token Cloudflare ficam só no `.env` da VPS.
- O Caddy publica `client.`, `distributor.` e `rpc.<domínio>` nas portas 80/443 da VPS, com registros DNS-only (A -> IP da VPS); `oracle.<domínio>` (3001/3002) e `ota.<domínio>:3443` também são DNS-only. O firewall da VPS precisa liberar 80, 443, 3001, 3002 e 3443. O Cloudflare Tunnel continua no Compose como alternativa, desligado por padrão (profile `tunnel`, desde 2026-10-23): em 2026-10-22 os IPs do proxy Cloudflare atribuídos ao domínio deixaram de ser alcançáveis por parte das redes brasileiras (timeout), enquanto o IP da VPS seguia acessível.
- O Foundry está fixado em `v1.8.5` em `compose.yaml`, `contracts/Dockerfile` e `ci.yml`; altere os três juntos. Arquivos de estado do Anvil não são compatíveis entre versões.
- **Um merge para `main` nunca reimplanta o contrato:** `vps-decide.sh` mantém qualquer contrato com bytecode e `owner()` correto, sem comparar bytecode. Uma mudança na interface pública do contrato, portanto, quebra o Oracle e os dApps da VPS até a migração deliberada (`vps-up.sh --fresh`, com autorização), descrita em [`docs/leitura-consolidada.md` §7](docs/leitura-consolidada.md#7-migração-deliberada-só-com-autorização-explícita).
- **Situação da VPS:** migrada com `vps-up.sh --fresh` (autorizado) em 2026-10-21 e 2026-10-22 (`v0.23.0`); registro em [`docs/seguranca.md` §4](docs/seguranca.md#4-estado-da-vps). Em 2026-10-27 o ESP32-001 foi recadastrado como medidor 4 e refez o enrollment, já em modo `REAL`.
- Não há rollback automático de deploy. `deploy-vps.sh` aceita uma tag ou SHA.

Detalhes: [`docker/README.md`](docker/README.md).

## 18. Limitações conhecidas

- Calibração só de bancada (multímetro classe hobby, uma carga resistiva de 40 W, corrente de referência nominal, sem correção de fase); validação metrológica pendente.
- Tamper é simulado por software; não há sensor físico de lacre.
- Secure Boot V2 está preparado no build, mas **não** ativado em eFuse; não há Flash Encryption.
- O binário OTA não é assinado: a integridade depende do SHA-256 on-chain, que chega ao ESP32 via Oracle. O anti-rollback é um piso de `securityVersion` no contrato e na NVS, não em eFuse. A versão e o código (SHA-256 da imagem) em execução são autodeclarados: o firmware mede a própria imagem, e o contrato recusa leituras se o código divergir do publicado, mas sem Secure Boot um firmware adulterado pode informar o hash legítimo.
- As chaves privadas ficam na NVS sem proteção de hardware (não é secure element).
- A VPS roda Anvil com chain ID `31337`, controlado pelo operador; não é Ethereum pública, testnet independente nem consenso descentralizado.
- O RPC Gateway não tem autenticação; há só um limite por IP (1200 chamadas/min).
- Cobranças e pagamentos em ETH são demonstração. O contrato rejeita cobranças com intervalos sobrepostos no mesmo medidor (correção do B1); o contrato da VPS tem essa regra desde a reimplantação de 2026-10-21.
- O equivalente em R$ vem da cotação pública do CoinGecko e é só informativo: não entra em transações nem é registrado on-chain, e o navegador expõe o IP ao provedor.
- Lista completa de pendências técnicas, com impacto e correção proposta: [`docs/seguranca.md`](docs/seguranca.md).

## 19. Considerações de segurança

- Nunca versionar `.env`, `.docker/vps.env`, chaves privadas, mnemonic, tokens do Tunnel, chaves de CA, certificados locais de dispositivo, dados de enrollment ou `src/secrets.h`, `src/tls_ca.h` e `src/tls_ota_ca.h` do firmware. O CI falha com arquivos sensíveis versionados.
- A ESP32 usa Ed25519 para autenticar conteúdo e enrollment e ECDSA P-256, separado, para mTLS. As duas chaves nunca são impressas nem transmitidas.
- Leituras exigem certificado mTLS e assinatura Ed25519; isso autentica a origem e a integridade do payload dentro das premissas de confiança, mas não comprova a precisão física da medição.
- O listener de leituras nunca cai para TLS unilateral, e o firmware nunca usa `setInsecure()`.
- O contrato é a autoridade final: verificações de UI e do Oracle não substituem as regras on-chain (owner, Oracle autorizado, consentimento do cliente, latch de tamper, monotonicidade).
- Este projeto **não** deve ser considerado seguro ou pronto para produção só porque compila e passa nos testes. Postura atual, achados da auditoria e pendências: [`docs/seguranca.md`](docs/seguranca.md).

## 20. Documentação por componente

| Documento | Conteúdo |
|---|---|
| [`docs/arquitetura.md`](docs/arquitetura.md) | Arquitetura implementada, diagramas de sequência e máquinas de estados |
| [`docs/seguranca.md`](docs/seguranca.md) | Postura de segurança, achados da auditoria e pendências |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Guia de desenvolvimento, padrões e checklist para componentes críticos |
| [`docs/protocol/esp32-oracle.md`](docs/protocol/esp32-oracle.md) | Protocolo e serialização canônica ESP32 ↔ Oracle |
| [`docs/leitura-consolidada.md`](docs/leitura-consolidada.md) | Leitura periódica (`v0.16.0`) e migração da VPS |
| [`docs/contrato-inteligente.md`](docs/contrato-inteligente.md) | O que o `EnergyRegistry` faz e armazena, fluxos, invariantes e limitações |
| [`docs/ota-remoto.md`](docs/ota-remoto.md) | OTA controlado on-chain, rollback, anti-rollback, demonstração e limitações |
| [`docs/resumo-projeto.md`](docs/resumo-projeto.md) | Material de estudo: eletricidade, medição, segurança, OTA e faturamento |
| [`docs/tcc/arquitetura_foundry.md`](docs/tcc/arquitetura_foundry.md) | Concepção original do TCC (proposta, não o estado implementado) |
| [`contracts/README.md`](contracts/README.md) | Contrato, regras, Seed e comandos Foundry |
| [`services/oracle/README.md`](services/oracle/README.md) | Oracle: configuração, enrollment, códigos HTTP e testes |
| [`services/ota/README.md`](services/ota/README.md) | Servidor OTA e publicação de firmware |
| [`firmware/esp32/README.md`](firmware/esp32/README.md) | Firmware, hardware, modos, calibração e enrollment |
| [`apps/client/README.md`](apps/client/README.md), [`apps/distributor/README.md`](apps/distributor/README.md) | dApps |
| [`packages/README.md`](packages/README.md), [`packages/ui/README.md`](packages/ui/README.md) | Pacotes compartilhados e design system |
| [`docker/README.md`](docker/README.md), [`docker/rpc-gateway/README.md`](docker/rpc-gateway/README.md) | Compose, certificados, VPS, Cloudflare Tunnel e RPC Gateway |

Para comportamento real, prevalecem o código e os READMEs de cada componente. O material de [`docs/tcc/`](docs/tcc/arquitetura_foundry.md) descreve a proposta original.

**Licença:** não há arquivo de licença versionado; nenhuma licença é declarada neste repositório.

**Troubleshooting:** submódulo ausente → `git submodule update --init --recursive`; portas locais ocupadas → verifique `8545`, `3001`, `3002`, `3443`, `5173` e `5174`; dApp sem contrato → reconstrua após mudar `VITE_ENERGY_REGISTRY_ADDRESS`; carteira não conecta → confira chain ID `31337` e o RPC (após recriar o Anvil, limpe a atividade da conta na MetaMask); Oracle rejeita TLS → confira NTP, SAN, CA pública e certificado de cliente; OTA → confira `services/ota/firmware/<versão>.bin` e se o SHA-256 registrado é o do binário (`SHA-256 mismatch` na serial). Mais casos: [`docker/README.md`](docker/README.md) e [`services/oracle/README.md`](services/oracle/README.md#troubleshooting).
