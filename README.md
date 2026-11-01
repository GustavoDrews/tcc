# TCC — Medição de energia com ESP32, Oracle e blockchain

**Versão de referência:** `v0.28.0`. A `v0.28.0` passa código, interfaces e logs para pt-BR ([ADR 0012](docs/adr/0012-identificadores-em-portugues.md)): o contrato vira `RegistroEnergia` (as regras são as da `v0.24.0`, a ABI é nova), o protocolo ESP32 ↔ Oracle vai para a versão 2 (firmware `2.0.0`) e a API e o banco ganham nomes em pt-BR. É uma migração única, com contrato novo, firmware regravado e banco recriado ([`docs/implantacao-e-migracao.md`](docs/implantacao-e-migracao.md)). A `v0.24.0` **removeu a atualização remota de firmware (OTA)**, por orientação do orientador (2026-10-28): o firmware vem gravado e certificado, a versão é só um campo informativo do cadastro do medidor, e o intervalo de envio é fixo no firmware (24 h). Ver [§17](#17-implantação-vps-cloudflare-e-cicd) sobre a migração da VPS.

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

O projeto investiga como registrar medições de energia de forma verificável usando um medidor baseado em ESP32, um Oracle e um contrato Solidity. A ESP32 coleta ou simula medições a cada 10 s, mantém um contador cumulativo de energia persistido e envia ao Oracle um resumo assinado com Ed25519 por período (24 h por padrão, ajustável on-chain), além de uma leitura imediata quando detecta violação; assim a escrita on-chain fica em uma transação por medidor por período. O Oracle valida identidade, assinatura e regras da aplicação antes de publicar a transação em `RegistroEnergia`. Os dApps Client (cliente) e Distributor (distribuidora) leem e administram o mesmo contrato por JSON-RPC, sem backend próprio.

A blockchain preserva os dados recebidos e as regras de registro; ela **não** prova que o sensor foi instalado corretamente, que a leitura física está calibrada ou que o dispositivo não foi adulterado. Essas limitações fazem parte do escopo experimental, não são garantias fornecidas pela blockchain.

## 2. Problema

Medição de energia é um dado físico. Nada na blockchain, por si só, prova que o sensor está bem instalado e calibrado ou que o dispositivo não foi adulterado (*Oracle Problem*). O TCC propõe reduzir essa lacuna com um medidor que tem identidade criptográfica própria, comunicação autenticada, firmware identificado por versão e um registro on-chain auditável.

> **Nota (2026-10-28).** A pergunta de pesquisa e o objetivo geral abaixo ainda citam atualização segura de firmware, que saiu do escopo na `v0.24.0` (ver o estado dos objetivos 4, 5, 6 e 11 na tabela). O texto precisa ser revisado com o orientador.

**Pergunta de pesquisa.** Como integrar dispositivos IoT de monitoramento de consumo de energia elétrica a uma arquitetura baseada em atualização segura de firmware, Oracle e blockchain, garantindo a rastreabilidade das versões de software e a auditabilidade das medições registradas?

## 3. Objetivos e escopo

**Objetivo geral.** Desenvolver um protótipo de monitoramento de consumo de energia elétrica residencial com ESP32, sensores de tensão e corrente, atualização segura de firmware, Oracle e Smart Contract, possibilitando o registro auditável das medições e da identidade do software executado no dispositivo.

| # | Objetivo específico | Estado na `v0.25.0` |
|---|---|---|
| 1 | Aquisição de tensão e corrente com ESP32 (ZMPT101B, ZMCT103C) | Implementado: sensores medindo em `REAL` (medidor 4 na VPS, firmware `2.0.0`) |
| 2 | Processamento: tensão, corrente, potência, FP e energia acumulada | Implementado (`calculo_sensores.cpp`, contador persistido na NVS) |
| 3 | Calibração com instrumento de referência | Parcial: calibração de bancada (multímetro + lâmpada incandescente de 40 W; corrente −0,8 %, potência −2,9 %), não metrológica; ver `firmware/esp32/README.md` |
| 4 | Atualização remota de firmware (OTA) | **Fora do escopo** (orientador, 2026-10-28): removido na `v0.24.0`. O firmware é gravado e certificado antes da instalação |
| 5 | Integridade do firmware (assinatura) | **Fora do escopo** (orientador): sem assinatura nem proteção de imagem |
| 6 | Rollback e anti-rollback | **Fora do escopo**: sem troca remota de imagem, não há o que reverter |
| 7 | Identidade por dispositivo | Implementado (Ed25519 + P-256/mTLS, ativação com token) |
| 8 | Smart Contract em Solidity | Implementado (`RegistroEnergia.sol`) |
| 9 | Testes automatizados com Foundry | Implementado (`contracts/test/`) |
| 10 | Oracle que recebe, valida e encaminha leituras | Implementado (`services/oracle`) |
| 11 | Hashes de firmware e de medições on-chain | Parcial: `hashDados` das medições on-chain; o hash do firmware e o código em execução saíram com o OTA, e a versão é só informativa (sem atestação) |
| 12 | Violação/lacre | Parcial: modelo e trava on-chain; detecção **simulada**, sem sensor físico |
| 13 | Avaliação de integridade, auditabilidade e limitações | Em andamento: só são reportados resultados com evidência e método documentados |

**Dentro do escopo:** medição, assinatura, Oracle, contrato, dApps Client/Distributor, leitura consolidada periódica (intervalo fixo de 24 h), tarifa/fatura/pagamento em ETH como demonstração e o **portal da distribuidora autenticado**: login e senha, três perfis (Administrador, Gerente, Funcionário), API FastAPI + PostgreSQL, papel de operador no contrato e relayer com chave própria (`docs/autenticacao-rbac.md`, `docs/carteiras-e-relayer.md`).

**Fora do escopo (roadmap):** atualização remota de firmware (OTA), cadastro em duas etapas pelo cliente e configuração de Wi-Fi dos medidores pelo cliente (adiados, sem especificação; o dApp Client não foi alterado), calibração metrológica, sensor físico de violação, secure element/proteção contra extração física de chaves, blockchain pública ou consenso descentralizado (o Anvil é controlado pelo operador).

## 4. Arquitetura

```mermaid
flowchart LR
  subgraph Dispositivo
    ESP32[ESP32<br/>medição + assinatura]
  end
  subgraph Serviços
    Oracle[Oracle<br/>:3001 mTLS / :3002 ativação]
    API[API FastAPI<br/>login, perfis, relayer]
    PG[(PostgreSQL)]
  end
  subgraph Blockchain
    Registry[RegistroEnergia<br/>no Anvil, chain 31337]
  end
  subgraph Navegador
    Client[dApp Client]
    Distributor[dApp Distributor]
    Wallet[Carteira EIP-1193]
  end
  ESP32 -->|POST /leituras, /config-dispositivo<br/>HTTPS + mTLS| Oracle
  ESP32 -->|POST /ativacao<br/>HTTPS + token| Oracle
  Oracle -->|registrarLeitura, provisionarDispositivo| Registry
  Client -->|JSON-RPC leitura| Registry
  Distributor -->|JSON-RPC leitura| Registry
  Distributor -->|HTTPS /api, cookie de sessão| API
  API --> PG
  API -->|operador: eth_sendRawTransaction<br/>via RPC Gateway| Registry
  Wallet -->|cliente: pagamento · owner: tarifa e operadores| Registry
```

**Local:** os dApps falam direto com o Anvil em `http://127.0.0.1:8545`. **VPS:** os dApps e o RPC entram pelo Caddy da VPS (HTTPS com Let's Encrypt, registros DNS-only); o navegador nunca acessa o Anvil diretamente, só o [RPC Gateway](docker/rpc-gateway/README.md), que filtra os métodos JSON-RPC. O Oracle é acessado diretamente pelos dispositivos:

```text
Internet -> Caddy (VPS :443)
  ├── client.<domínio>      -> Client
  ├── distributor.<domínio> -> Distributor
  └── rpc.<domínio>         -> RPC Gateway -> Anvil (sem porta pública)

ESP32 -> oracle.<domínio>:3001 (leituras e consulta da trava de violação, mTLS)
ESP32 -> oracle.<domínio>:3002 (bootstrap de ativação, HTTPS)
```

O Distributor **não** usa carteira para entrar nem para as operações do dia a dia: o funcionário faz login, a API aplica o perfil e assina com uma conta de **operador** (revogável no contrato); só tarifa e lista de operadores são assinadas na carteira do **owner**, no navegador. A VPS ainda **não** tem API nem PostgreSQL: o portal novo depende de uma migração deliberada (`docs/implantacao-e-migracao.md`).

Diagramas de sequência (ativação, leitura, consulta da trava de violação, cobrança e pagamento, login e operação pelo relayer) e máquinas de estados: [`docs/arquitetura.md`](docs/arquitetura.md).

## 5. Componentes

| Componente | Pasta | Responsabilidade e limites |
|---|---|---|
| `RegistroEnergia` | `contracts/` | Autoridade final: medidores (com a versão informativa do firmware), identidade Ed25519, Oracles e operadores, leituras, violação, tarifas, cobranças e pagamentos. Não lê sensores nem armazena binários. |
| Oracle | `services/oracle/` | Recebe leituras e a consulta da trava de violação por mTLS e ativação por listener HTTPS separado; lê a identidade no contrato a cada requisição, verifica certificados/assinaturas e envia transações via viem. Não mantém registro off-chain. |
| Firmware ESP32 | `firmware/esp32/` | Medição e modos, identidades Ed25519 e TLS P-256 separadas, sequência persistente, protocolo canônico, comunicação com o Oracle e consulta da trava de violação. Sem OTA. |
| Client | `apps/client/` | Portal do Cliente: medidores, consumo mensal, faturas, pagamento com a carteira, segunda via/recibo e aceite de transferência do medidor. |
| API | `services/api/` | Autentica os funcionários (Argon2id, sessão por cookie), aplica os perfis, executa as operações on-chain como operador (relayer, com idempotência e reconciliação), registra operações e auditoria no PostgreSQL. **Não** tem a chave do owner. |
| Distributor | `apps/distributor/` | Portal da Distribuidora: login, medidores (cadastro com a versão informativa do firmware), tarifa e faturamento em lote, operações, carteiras de operador, usuários e auditoria, conforme o perfil. |
| Pacotes `@tcc/*` | `packages/` | `abi` (ABI versionada), `config` (rede), `types` (structs do contrato) e `ui` (design system dos dApps). |
| RPC Gateway | `docker/rpc-gateway/` | Proxy com allowlist de métodos JSON-RPC na VPS. |
| Infraestrutura | `compose*.yaml`, `docker/`, `.github/workflows/` | Compose local e VPS, Caddy (Cloudflare Tunnel opcional), CI e deploy. |

## 6. Fluxo dos dados

1. **Ativação (uma vez por dispositivo).** O operador gera um token de uso único no Oracle (`npm run ativacao:criar`). A ESP32 envia chave pública Ed25519, prova de posse e CSR P-256 para `POST /ativacao` (porta 3002). O Oracle confere o token e o vínculo `idMedidor`↔`idDispositivo` on-chain e chama `provisionarDispositivo`. O certificado de cliente é assinado offline e importado pela serial.
2. **Aquisição.** A cada 5 s a ESP32 mede (ou simula) e acumula energia; o contador é gravado na NVS a cada 5 min.
3. **Envio periódico.** Ao fim do período (ou imediatamente em caso de violação), a ESP32 reserva uma `sequencia`, monta o texto canônico, assina o SHA-256 com Ed25519 e faz `POST /leituras` por mTLS.
4. **Validação no Oracle.** O `idDispositivo` vem do URI SAN do certificado e precisa coincidir com o JSON e com o registro on-chain; a assinatura é verificada com a chave pública lida do contrato; o Oracle calcula `hashDados = keccak256(abi.encode(...))` e envia `registrarLeitura`.
5. **Regras on-chain.** O contrato exige Oracle autorizado, medidor ativo, `sequencia` e `timestamp` crescentes, contador não decrescente, trava de violação e `hashDados` coerente; emite `LeituraRegistrada` e `ResumoEnergiaRegistrado`.
6. **Resposta e reenvio.** 201/200 encerra; 502/504 faz a ESP32 reenviar o mesmo payload (o Oracle reconcilia com o estado on-chain sem duplicar transação); 409/422 descarta o payload.
7. **Consulta da trava de violação.** A cada 5 min a ESP32 chama `POST /config-dispositivo`; o Oracle só lê o contrato e devolve `violacaoDetectada`, para o dispositivo limpar a trava local quando a distribuidora regulariza o medidor. Não há OTA: o firmware vem gravado e a versão é informativa.
8. **Portal da distribuidora.** O funcionário entra com usuário e senha; a API confere o perfil, simula a chamada, assina com a chave do operador e grava quem pediu o quê (`operacoes_chain`); o dApp confere o receipt no RPC público. Tarifa e operadores são assinados na carteira do owner e registrados na API com a evidência da cadeia (`docs/api.md` §3).
9. **dApps.** O Distributor emite cobranças entre duas leituras (`criarCobranca`) e pode cancelar uma ainda não paga (`cancelarCobranca`, com motivo, sem estorno) para refaturar o período; o Client paga em ETH (`pagarCobranca`), e o valor vai direto ao owner. Ambos leem o contrato por JSON-RPC; as escritas são assinadas pela carteira.

Protocolo completo: [`docs/protocol/esp32-oracle.md`](docs/protocol/esp32-oracle.md). Leitura consolidada: [`docs/leitura-consolidada.md`](docs/leitura-consolidada.md).

## 7. Tecnologias

| Camada | Tecnologia | Justificativa |
|---|---|---|
| Contrato | Solidity `^0.8.13`, Foundry `v1.8.5` (forge-std) | Testes, fuzz, scripts e Anvil na mesma ferramenta; validação exclusivamente com Foundry, como exigido no TCC |
| Nó EVM | Anvil (chain ID `31337`) | Ambiente controlado e reproduzível para a demonstração; não é rede pública |
| Oracle | Node.js 24, TypeScript, viem 2, Vitest 3 | Tipagem forte com `bigint` para valores on-chain; `node:crypto` para Ed25519 e mTLS nativos |
| API do portal | Python 3.13, FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 18, Argon2id, web3.py, `uv`, pytest, ruff, mypy | Autenticação, RBAC, relayer e auditoria; migrações versionadas; tipagem estrita |
| dApps | React 19, Vite 7, TypeScript 5.9, viem | SPAs estáticas; Client assina com a carteira do cliente; Distributor fala com a API (sessão) e lê o contrato por JSON-RPC |
| Firmware | PlatformIO (`espressif32@7.1.3`), Arduino, Unity | Ecossistema do ESP32 com testes nativos da lógica pura |
| Criptografia do dispositivo | Ed25519 (`rweather/Crypto`), ECDSA P-256 (mbedTLS) | Ed25519 é compatível entre ESP32 e Node para assinar conteúdo; P-256 é suportado pelo mbedTLS para mTLS |
| Infraestrutura | Docker Compose, Caddy, GitHub Actions | Mesmo Compose local e na VPS (override), dApps e RPC publicados pelo Caddy com HTTPS (Cloudflare Tunnel opcional, profile `tunnel`) e CI que roda todas as suítes |

## 8. Estrutura do repositório

```text
.
├── .github/workflows/  # ci.yml (todas as suítes) e deploy-vps.yml
├── apps/
│   ├── client/         # dApp do cliente
│   └── distributor/    # dApp da distribuidora
├── contracts/          # RegistroEnergia.sol, scripts Implantacao/DadosIniciais, testes Foundry e forge-std (submódulo)
├── docker/             # RPC Gateway, nginx dos dApps, scripts operacionais e guia do Compose
├── docs/               # Arquitetura, segurança, protocolo, leitura consolidada e material do TCC
├── firmware/esp32/     # Firmware PlatformIO, testes nativos e guia de hardware
├── packages/           # @tcc/abi, @tcc/config, @tcc/types e @tcc/ui
├── services/
│   ├── api/            # API FastAPI do portal: autenticação, RBAC, relayer, migrações e testes
│   └── oracle/         # Serviço TypeScript, ativação, validação e testes
├── compose.yaml        # Ambiente local
├── compose.api.yaml    # Overlay LOCAL: API + PostgreSQL + RPC Gateway (não vale para a VPS)
├── compose.vps.yaml    # Override da VPS
└── CONTRIBUTING.md     # Guia de desenvolvimento
```

## 9. Pré-requisitos

- **Ambiente local com Docker:** Git com submódulos, Docker Engine e Docker Compose v2. O Compose constrói os serviços e os contratos; Node.js, Foundry e Python no host não são necessários para o fluxo Docker.
- **Desenvolvimento e testes por componente:** Node.js 24 e npm (Client, Distributor, Oracle, RPC Gateway); [`uv`](https://docs.astral.sh/uv/) com CPython 3.13 e Docker para o PostgreSQL de teste (API); Foundry `v1.8.5` (contratos e Anvil); PlatformIO CLI `6.2.0` ou extensão PlatformIO (firmware); `openssl` (ativação do Oracle).
- **Carteira:** navegador com MetaMask ou carteira EIP-1193 compatível (cliente: pagar fatura; administrador: tarifa e operadores com a conta do owner). O login do portal da distribuidora **não** usa carteira.
- **Firmware físico:** ESP32-WROOM-32 (DOIT ESP32 DEVKIT V1), sensores condicionados ZMPT101B e ZMCT103C, alimentação e isolamento elétrico apropriados. **Nunca conecte a tensão de rede diretamente à ESP32.**
- **VPS:** Docker/Compose, DNS/firewall (80, 443, 3001, 3002) e os secrets do GitHub Environment `production`. Nenhum valor secreto deve ser copiado para este repositório.

## 10. Instalação e configuração

```sh
git clone --recurse-submodules https://github.com/GustavoDrews/tcc.git
cd tcc
cp .env.example .env
```

Se o clone foi feito sem submódulos: `git submodule update --init --recursive`. No ambiente local, `ORACLE_CHAVE_PRIVADA` deve ser a chave de desenvolvimento da conta #0 do Anvil (pública, só para a chain local). Nunca use uma chave de produção. Detalhes de serviços, certificados e carteira: [`docker/README.md`](docker/README.md).

## 11. Variáveis de ambiente

Arquivo `.env` na raiz (modelo: [`.env.example`](.env.example); nunca versionado):

| Variável | Onde | Uso |
|---|---|---|
| `ORACLE_CHAVE_PRIVADA` | local e VPS | Carteira do Oracle. Local: conta #0 do Anvil. VPS: conta #0 derivada de `ANVIL_MNEMONICO` |
| `HOST_PUBLICACAO` | opcional | Interface onde o Oracle (e, localmente, os dApps) são publicados; `0.0.0.0` na VPS |
| `URL_RPC_NAVEGADOR` | opcional | RPC embutido no build dos dApps (`http://127.0.0.1:8545` local; `https://rpc.<domínio>` na VPS) |
| `VERSAO_FOUNDRY` | opcional | Versão do Foundry (padrão `v1.8.5`, igual ao CI) |
| `ANVIL_MNEMONICO` | VPS | Mnemonic própria do Anvil da VPS; vazio localmente |
| `CLOUDFLARE_TOKEN_TUNEL`, `COMPOSE_PROFILES=tunnel` | VPS, opcional | Tunnel Cloudflare (alternativa ao Caddy, desligado por padrão) |
| `DOMINIO_PUBLICO`, `VERSAO_CLOUDFLARED` | VPS, opcional | Domínio base dos hostnames e versão do `cloudflared` |

Definidas pelos scripts, não pelo `.env`: `ENDERECO_REGISTRO_ENERGIA` (lido de `.docker/local.env` após a implantação com os dados iniciais), `HOST_UID`/`HOST_GID`, `CERT_SAN_ORACLE` (com padrão no `compose.yaml`).

Variáveis por componente:

- **Oracle:** tabela completa em [`services/oracle/README.md`](services/oracle/README.md#configuração).
- **API:** tabela completa em [`docs/desenvolvimento.md` §4](docs/desenvolvimento.md#4-variáveis-de-ambiente) (modelo: [`services/api/.env.example`](services/api/.env.example)). As senhas do banco e a chave do relayer de desenvolvimento são geradas pelo `subir.sh` em `.docker/`.
- **dApps (build):** `VITE_URL_RPC_ANVIL`, `VITE_ENDERECO_REGISTRO_ENERGIA`; o Distributor também usa `VITE_URL_BASE_API` (padrão `/api`).
- **RPC Gateway:** `URL_RPC_DESTINO`, `ORIGENS_PERMITIDAS`, `PORTA`.
- **Firmware:** `src/segredos.h`, a partir do template, e flags `-D`.

## 12. Executar cada serviço

**Stack completa (recomendado):**

```sh
./docker/scripts/subir.sh
```

O script executa `docker compose down`, recria o Anvil local do zero, sobe o PostgreSQL, gera certificados de desenvolvimento, implanta o contrato com os dados iniciais (autorizando o relayer de desenvolvimento como operador), roda a **migração do banco como job explícito** e sobe os serviços com healthchecks. **Não use esse script na VPS.** Depois, crie o primeiro administrador (a senha é pedida no terminal): `COMPOSE_FILE=compose.yaml:compose.api.yaml docker compose run --rm api python -m tcc_api.cli criar-administrador --usuario <usuario>`.

| Serviço local | URL/porta |
|---|---|
| Client | <http://127.0.0.1:5173> |
| Distributor (login e senha; a API fica atrás do nginx dele, em `/api/`) | <http://127.0.0.1:5174> |
| Anvil RPC | <http://127.0.0.1:8545> |
| Oracle (leituras e trava de violação, mTLS) | `https://127.0.0.1:3001` |
| Oracle (ativação, HTTPS) | `https://127.0.0.1:3002/ativacao` |

**Componentes isolados:**

| Componente | Comando | Guia |
|---|---|---|
| Contrato (Anvil + implantação) | `anvil` e `forge script script/Implantacao.s.sol ...` | [`contracts/README.md`](contracts/README.md#comandos) |
| Oracle | `cd services/oracle && npm ci && npm run dev` (exige `.env` e certificados) | [`services/oracle/README.md`](services/oracle/README.md) |
| API | `cd services/api && uv sync --frozen && uv run uvicorn tcc_api.main:criar_app --factory` (exige PostgreSQL, migração e variáveis `API_*`) | [`docs/desenvolvimento.md`](docs/desenvolvimento.md) |
| Client | `cd apps/client && npm ci && npm run dev` | [`apps/client/README.md`](apps/client/README.md) |
| Distributor | `cd apps/distributor && npm ci && npm run dev` | [`apps/distributor/README.md`](apps/distributor/README.md) |
| RPC Gateway | `cd docker/rpc-gateway && npm start` | [`docker/rpc-gateway/README.md`](docker/rpc-gateway/README.md) |
| Firmware | `cd firmware/esp32 && pio run -e esp32dev -t upload` | [`firmware/esp32/README.md`](firmware/esp32/README.md) |

## 13. Testes

Execute a partir do diretório de cada componente:

| Área | Comando |
|---|---|
| Contratos | `cd contracts && forge fmt --check && forge build --sizes && forge test -vvv` |
| API | `cd services/api && uv sync --frozen && uv run ruff check . && uv run mypy src && uv run pytest tests/unit`; integração (PostgreSQL + Anvil efêmeros): `docs/testes.md` §3 |
| Oracle (unitários) | `cd services/oracle && npm ci && npm run typecheck && npm test` (exige `forge build` antes) |
| Oracle (integração) | `anvil --port 18545 &` e `ORACLE_URL_RPC=http://127.0.0.1:18545 npm run test:integracao` |
| Client / Distributor (unitários) | `cd apps/<app> && npm ci && npm test` (inclui os testes de `packages/ui`) |
| Client / Distributor (integração) | Anvil efêmero, `forge build`, implantação + dados iniciais (`cd contracts && URL_RPC=http://127.0.0.1:18546 ARQUIVO_SAIDA=/tmp/r.env sh ../docker/scripts/implantar-contrato.sh`), depois `VITE_URL_RPC_ANVIL=... VITE_ENDERECO_REGISTRO_ENERGIA=... npm run test:integracao`, com um Anvil por app |
| RPC Gateway | `cd docker/rpc-gateway && npm test` |
| Firmware | `cd firmware/esp32 && pio test -e native` |
| Decisão de deploy da VPS | `./docker/scripts/testar-vps-decidir.sh` (Anvil próprio na porta 18599, sem Docker) |
| Compose | `docker compose -f compose.yaml config -q`; local com API: `-f compose.yaml -f compose.api.yaml`; VPS: `-f compose.vps.yaml` (exige as variáveis da VPS, ou placeholders como no CI) |

- As suítes de integração nunca aparecem como "puladas": `npm test` só carrega os unitários e `npm run test:integracao` falha se não houver nó.
- **Nunca rode as suítes de integração contra o Anvil da stack em 8545.** A suíte do Oracle avança o tempo e desliga o automine; a do Distributor cria uma cobrança e a do Client paga a fatura #13.
- Resultados reais, cobertura, verificação manual e testes adaptados: [`docs/testes.md`](docs/testes.md).
- O CI (`.github/workflows/ci.yml`) roda todas essas suítes (a API num job com PostgreSQL e Anvil próprios), publica relatório JUnit e o log do Anvil, constrói as imagens Docker e verifica arquivos sensíveis.
- Testes com hardware, Tunnel real e VPS são manuais. Roteiro: [`docs/leitura-consolidada.md`](docs/leitura-consolidada.md).

## 14. Builds

| Artefato | Comando |
|---|---|
| Contrato | `cd contracts && forge build --sizes` (bytecode ~15 KB, abaixo do limite EIP-170) |
| ABI versionada | `npm run generate --prefix packages/abi` (após mudança de interface do contrato) |
| Oracle | `cd services/oracle && npm run build` |
| API (imagem) | `docker build -f services/api/Dockerfile -t tcc-api:local .` |
| Client / Distributor | `cd apps/<app> && npm run build` (executa `tsc --noEmit` e `vite build`) |
| Firmware | `cd firmware/esp32 && pio run -e esp32dev` |
| Imagens Docker | `docker compose -f compose.yaml -f compose.vps.yaml build client distributor oracle rpc-gateway` |

## 15. Demonstração local

1. `cp .env.example .env`, preencha `ORACLE_CHAVE_PRIVADA` com a chave da conta #0 do Anvil e rode `./docker/scripts/subir.sh`. Crie o administrador do portal (comando na §12).
2. Na MetaMask, adicione a rede local: RPC `http://127.0.0.1:8545`, chain ID `31337`, moeda `ETH`. Importe só contas de desenvolvimento do Anvil (conta #0 para a governança do Administrador; contas #1–#3 para os clientes).
3. O DadosIniciais cria o cenário: conta #0 = distribuidora (owner); contas #1, #2 e #3 = clientes A, B e C; 3 medidores (versão informativa do firmware 1.0.0) com leituras mensais; 12 faturas pagas e 3 pendentes (ids 13 a 15). Detalhes: [`contracts/README.md`](contracts/README.md#dadosiniciais-local).
4. **Portal da Distribuidora** (<http://127.0.0.1:5174>, **usuário e senha**): como Administrador, crie um Gerente e um Funcionário; veja medidores, faturamento em lote (o medidor 3 tem um período sem fatura), operações e auditoria. Alterar a tarifa em R$/kWh abre a MetaMask: assine com a conta #0 (owner).
5. **Portal do Cliente** (<http://127.0.0.1:5173>, contas #1–#3): consumo mensal, segunda via e pagamento da fatura com o ETH exato. Se a distribuidora propuser a transferência de um medidor (`proporClienteMedidor`), o cliente atual pode aceitá-la na página **Medidor**.
6. **ESP32 (opcional):** ativação e envio de leituras conforme [`firmware/esp32/README.md`](firmware/esp32/README.md).

## 16. Docker e scripts operacionais

| Script (`docker/scripts/`) | Uso |
|---|---|
| `subir.sh` | Stack local completa (recria o Anvil; PostgreSQL, certificados, implantação + dados iniciais, migração do banco, serviços). **Só local** |
| `implantar-contrato.sh` | Implantação + dados iniciais num RPC informado (`URL_RPC`, `ARQUIVO_SAIDA`); usado pelo `subir.sh`, pelo CI e pelos testes |
| `gerar-certificados.sh` | Certificados de desenvolvimento do Oracle e da Client CA |
| `anvil-entrada.sh` | Inicialização do Anvil (mnemonic e estado persistido) |
| `vps-subir.sh`, `vps-decidir.sh`, `implantar-vps.sh` | Operação na VPS. **Nunca execute localmente**: `--do-zero` apaga o estado da chain |
| `testar-vps-decidir.sh` | Testa a decisão de Implantacao/DadosIniciais do `vps-subir.sh` contra um Anvil local efêmero |

Compose, certificados, persistência, firewall e troubleshooting: [`docker/README.md`](docker/README.md).

## 17. Implantação (VPS, Cloudflare e CI/CD)

- O override de produção é `compose.vps.yaml`. O deploy acontece pelo `.github/workflows/deploy-vps.yml` em push para `main`, depois que o `ci.yml` passa, com o Environment `production` protegido, SSH com `known_hosts` conferido e smoke tests externos (chain ID, bloqueio de `eth_accounts`/`anvil_mine`, dApps respondendo 200).
- Secrets `VPS_HOST`, `VPS_USER`, `VPS_SSH_PRIVATE_KEY` e `VPS_KNOWN_HOSTS` ficam no GitHub Environment. Mnemonic do Anvil, chave do Oracle e token Cloudflare ficam só no `.env` da VPS.
- O Caddy publica `client.`, `distributor.` e `rpc.<domínio>` nas portas 80/443 da VPS, com registros DNS-only (A -> IP da VPS); `oracle.<domínio>` (3001/3002) também é DNS-only. O firewall da VPS precisa liberar 80, 443, 3001 e 3002. O Cloudflare Tunnel continua no Compose como alternativa, desligado por padrão (profile `tunnel`, desde 2026-10-23): em 2026-10-22 os IPs do proxy Cloudflare atribuídos ao domínio deixaram de ser alcançáveis por parte das redes brasileiras (timeout), enquanto o IP da VPS seguia acessível.
- O Foundry está fixado em `v1.8.5` em `compose.yaml`, `contracts/Dockerfile` e `ci.yml`; altere os três juntos. Arquivos de estado do Anvil não são compatíveis entre versões.
- **Um merge para `main` não reimplanta um contrato válido:** `vps-decidir.sh` mantém qualquer contrato com bytecode, `owner()` correto e o getter `proximoIdMedidor()`, sem comparar bytecode. O `EnergyRegistry` da `v0.27.0` não tem esse getter: cai em `implantar:abi-antiga`, e o `RegistroEnergia` é implantado na mesma chain. Fora esse caso, uma mudança na interface pública do contrato quebra o Oracle e os dApps da VPS até a migração deliberada (`vps-subir.sh --do-zero`, com autorização), descrita em [`docs/leitura-consolidada.md` §7](docs/leitura-consolidada.md#7-migração-deliberada-só-com-autorização-explícita).
- **Situação da VPS:** migrada com `vps-subir.sh --do-zero` (autorizado) em 2026-10-21 e 2026-10-22 (`v0.23.0`); registro em [`docs/seguranca.md` §4](docs/seguranca.md#4-estado-da-vps). Em 2026-10-27 o ESP32-001 foi recadastrado como medidor 4 e refez a ativação, já em modo `REAL`.
- Não há rollback automático de deploy. `implantar-vps.sh` aceita uma tag ou SHA.
- **Portal autenticado (branch `feat/autenticacao-distribuidora`, não mesclada):** exige API e PostgreSQL na VPS, rota `/api` no Caddy e um contrato com o papel de operador. **Um merge em `main` quebraria o portal da VPS** até a migração; roteiro e pendências em [`docs/implantacao-e-migracao.md`](docs/implantacao-e-migracao.md). Uma única migração do contrato cobre `cancelarCobranca`, a remoção do OTA e o papel de operador.
- **Migração para a `v0.28.0` (pt-BR):** contrato `RegistroEnergia` novo na mesma chain (o `EnergyRegistry` antigo continua legível com a ABI da `v0.27.0`), banco do portal recriado, `.env` com as variáveis novas e ESP32 regravado com o firmware `2.0.0` e uma ativação nova. Passo a passo em [`docs/implantacao-e-migracao.md`](docs/implantacao-e-migracao.md).
- **Migração para a `v0.24.0`:** a interface do contrato mudou (sem OTA), então a VPS precisa da migração deliberada acima. Depois dela, o medidor 4 precisa ser cadastrado de novo no dApp Distributor (com a versão informativa do firmware), refazer a ativação e ter o cliente reassociado. O firmware `1.4.0` já gravado continua compatível com o Oracle novo (ele ignora o corpo de `/config-dispositivo`); o serviço `ota` e a porta 3443 deixam de existir.

Detalhes: [`docker/README.md`](docker/README.md).

## 18. Limitações conhecidas

- Calibração só de bancada (multímetro classe hobby, uma carga resistiva de 40 W, corrente de referência nominal, sem correção de fase); validação metrológica pendente.
- Violação é simulado por software; não há sensor físico de lacre.
- Sem OTA, a integridade do firmware depende da certificação e da gravação física do dispositivo; nada on-chain verifica o software em execução. A versão do firmware no cadastro é só informativa e pode ser corrigida pela distribuidora.
- As chaves privadas ficam na NVS sem proteção de hardware (não é secure element).
- A VPS roda Anvil com chain ID `31337`, controlado pelo operador; não é Ethereum pública, testnet independente nem consenso descentralizado.
- O RPC Gateway não tem autenticação; há só um limite por IP (1200 chamadas/min).
- Portal da distribuidora: sem MFA nem recuperação de senha por e-mail; a chave do relayer é uma chave quente (revogável no contrato, com trilha pública); a chave do owner **ainda está na VPS** por desenho do protótipo (a API não a recebe); backup do PostgreSQL manual. Veja [`docs/seguranca-portal.md`](docs/seguranca-portal.md).
- Cobranças e pagamentos em ETH são demonstração. O contrato rejeita cobranças com intervalos sobrepostos no mesmo medidor (correção do B1); o contrato da VPS tem essa regra desde a reimplantação de 2026-10-21.
- O equivalente em R$ vem da cotação pública do CoinGecko e é só informativo: não entra em transações nem é registrado on-chain, e o navegador expõe o IP ao provedor.
- Lista completa de pendências técnicas, com impacto e correção proposta: [`docs/seguranca.md`](docs/seguranca.md).

## 19. Considerações de segurança

- Nunca versionar `.env`, `.docker/vps.env`, chaves privadas, mnemonic, tokens do Tunnel, chaves de CA, certificados locais de dispositivo, dados de ativação ou `src/segredos.h` e `src/ca_tls.h` do firmware. O CI falha com arquivos sensíveis versionados.
- A ESP32 usa Ed25519 para autenticar conteúdo e ativação e ECDSA P-256, separado, para mTLS. As duas chaves nunca são impressas nem transmitidas.
- Leituras exigem certificado mTLS e assinatura Ed25519; isso autentica a origem e a integridade do payload dentro das premissas de confiança, mas não comprova a precisão física da medição.
- O listener de leituras nunca cai para TLS unilateral, e o firmware nunca usa `setInsecure()`.
- O contrato é a autoridade final: verificações de UI, da API e do Oracle não substituem as regras on-chain (owner, operador, Oracle autorizado, aviso de troca de cliente, trava de violação, monotonicidade). **Esconder um botão não é autorização**: a API aplica os perfis em cada rota.
- Este projeto **não** deve ser considerado seguro ou pronto para produção só porque compila e passa nos testes. Postura atual, achados da auditoria e pendências: [`docs/seguranca.md`](docs/seguranca.md).

## 20. Documentação por componente

| Documento | Conteúdo |
|---|---|
| [`docs/arquitetura.md`](docs/arquitetura.md) | Arquitetura implementada, diagramas de sequência e máquinas de estados |
| [`docs/seguranca.md`](docs/seguranca.md) | Postura de segurança, achados da auditoria e pendências |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Guia de desenvolvimento, padrões e checklist para componentes críticos |
| [`docs/protocol/esp32-oracle.md`](docs/protocol/esp32-oracle.md) | Protocolo e serialização canônica ESP32 ↔ Oracle |
| [`docs/leitura-consolidada.md`](docs/leitura-consolidada.md) | Leitura periódica (`v0.16.0`) e migração da VPS |
| [`docs/contrato-inteligente.md`](docs/contrato-inteligente.md) | O que o `RegistroEnergia` faz e armazena, fluxos, invariantes e limitações |
| [`docs/autenticacao-rbac.md`](docs/autenticacao-rbac.md), [`docs/api.md`](docs/api.md), [`docs/banco-de-dados.md`](docs/banco-de-dados.md) | Login, sessão e perfis; endpoints e operações on-chain; PostgreSQL |
| [`docs/carteiras-e-relayer.md`](docs/carteiras-e-relayer.md), [`docs/seguranca-portal.md`](docs/seguranca-portal.md) | Papel de operador, relayer e custódia de chaves; ameaças do portal |
| [`docs/testes.md`](docs/testes.md), [`docs/desenvolvimento.md`](docs/desenvolvimento.md), [`docs/implantacao-e-migracao.md`](docs/implantacao-e-migracao.md), [`docs/manutencao.md`](docs/manutencao.md), [`docs/rastreabilidade.md`](docs/rastreabilidade.md), [`docs/adr/`](docs/adr/README.md) | Testes e resultados reais; ambiente local; migração da VPS; como estender; requisito → código → teste; decisões |
| [`docs/resumo-projeto.md`](docs/resumo-projeto.md) | Material de estudo: eletricidade, medição, segurança e faturamento |
| [`docs/tcc/arquitetura_foundry.md`](docs/tcc/arquitetura_foundry.md) | Concepção original do TCC (proposta, não o estado implementado) |
| [`contracts/README.md`](contracts/README.md) | Contrato, regras, DadosIniciais e comandos Foundry |
| [`services/oracle/README.md`](services/oracle/README.md), [`services/api/README.md`](services/api/README.md) | Oracle: configuração, ativação, códigos HTTP e testes; API do portal |
| [`firmware/esp32/README.md`](firmware/esp32/README.md) | Firmware, hardware, modos, calibração e ativação |
| [`apps/client/README.md`](apps/client/README.md), [`apps/distributor/README.md`](apps/distributor/README.md) | dApps |
| [`packages/README.md`](packages/README.md), [`packages/ui/README.md`](packages/ui/README.md) | Pacotes compartilhados e design system |
| [`docker/README.md`](docker/README.md), [`docker/rpc-gateway/README.md`](docker/rpc-gateway/README.md) | Compose, certificados, VPS, Cloudflare Tunnel e RPC Gateway |

Para comportamento real, prevalecem o código e os READMEs de cada componente. O material de [`docs/tcc/`](docs/tcc/arquitetura_foundry.md) descreve a proposta original.

**Licença:** não há arquivo de licença versionado; nenhuma licença é declarada neste repositório.

**Troubleshooting:** submódulo ausente → `git submodule update --init --recursive`; portas locais ocupadas → verifique `8545`, `3001`, `3002`, `5173` e `5174`; dApp sem contrato → reconstrua após mudar `VITE_ENDERECO_REGISTRO_ENERGIA`; carteira não conecta → confira chain ID `31337` e o RPC (após recriar o Anvil, limpe a atividade da conta na MetaMask); Oracle rejeita TLS → confira NTP, SAN, CA pública e certificado de cliente; Mais casos: [`docker/README.md`](docker/README.md) e [`services/oracle/README.md`](services/oracle/README.md#troubleshooting).
