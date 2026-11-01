# CLAUDE.md

Este arquivo fornece instruções ao Claude Code (claude.ai/code) ao trabalhar com código neste repositório.

Protótipo acadêmico (TCC): um medidor de energia ESP32 assina leituras com Ed25519, um Oracle as valida e as registra no contrato Solidity `RegistroEnergia` no Anvil (chain ID `31337`), e dois dApps React (Client, Distributor) leem/administram o contrato. O Distributor entra por **login e senha** (API FastAPI + PostgreSQL, três perfis, relayer com chave de **operador** do contrato); a chave do owner nunca fica na API. Docs, comentários e histórico de commits do repositório estão em português (pt-BR); mantenha novos docs no mesmo idioma. Estilo de resposta preferido (de `.github/copilot-instructions.md`): curto e direto, sem enrolação, preservando todo conteúdo técnico; código/comandos/caminhos/mensagens de erro ficam verbatim.

## Objetivo do TCC

**Problema.** Medição de energia é um dado físico: nada na blockchain prova que o sensor está bem instalado, calibrado ou que o dispositivo não foi adulterado (Oracle Problem). O TCC propõe reduzir essa lacuna com um medidor que tem identidade criptográfica própria, comunicação autenticada, firmware rastreável e um registro on-chain auditável.

**Pergunta de pesquisa.** Como integrar dispositivos IoT de monitoramento de consumo de energia elétrica a uma arquitetura baseada em atualização segura de firmware, Oracle e blockchain, garantindo a rastreabilidade das versões de software e a auditabilidade das medições registradas?

**Objetivo geral.** Desenvolver um protótipo de monitoramento de consumo de energia elétrica residencial com ESP32, sensores de tensão e corrente, atualização segura de firmware, Oracle e Smart Contract, possibilitando o registro auditável das medições e da identidade do software executado no dispositivo.

> **Nota (2026-10-28, orientação do orientador).** A atualização remota de firmware (OTA) e tudo que dependia dela (catálogo e hash de firmware on-chain, proposta e aprovação de versão, rollback, piso de `securityVersion`, código em execução e intervalo de envio ajustável) foram **removidos** na `v0.24.0`. Cada ESP32 sai com um firmware gravado e certificado (Inmetro); a versão fica só como campo **informativo** no cadastro do medidor (`Medidor.versaoFirmware`). A pergunta de pesquisa e o objetivo geral acima ainda citam atualização segura de firmware e rastreabilidade de versões: o texto precisa ser revisado com o orientador, e o código não deve ser apresentado como se ainda cumprisse esses trechos.

**Objetivos específicos e estado (`v0.29.0`; contrato com as regras da `v0.24.0` e os nomes em pt-BR da ADR 0012; interface atual do contrato em `docs/contrato-inteligente.md`):**

| # | Objetivo | Estado |
|---|---|---|
| 1 | Aquisição de tensão e corrente com ESP32 (ZMPT101B, ZMCT103C) | Implementado: sensores medindo em `REAL` (medidor 4 na VPS com o firmware `2.0.0` desde 2026-11-01) |
| 2 | Processamento: tensão, corrente, potência, FP e energia acumulada | Implementado (`calculo_sensores.cpp`, contador persistido na NVS) |
| 3 | Calibração com instrumento de referência | Parcial: calibração de bancada (multímetro + lâmpada incandescente de 40 W; corrente −0,8 %, potência −2,9 %), não metrológica; ver `firmware/esp32/README.md` |
| 4 | Atualização remota de firmware (OTA) | **Fora do escopo** (orientador, 2026-10-28): removido na `v0.24.0`. O firmware é gravado e certificado antes da instalação; a versão é informativa |
| 5 | Integridade do firmware (assinatura) | **Fora do escopo** (orientador): sem assinatura nem proteção de imagem |
| 6 | Rollback e anti-rollback | **Fora do escopo**: sem troca remota de imagem, não há o que reverter (removido com o OTA) |
| 7 | Identidade por dispositivo | Implementado (Ed25519 + P-256/mTLS, ativação com token) |
| 8 | Smart Contract em Solidity | Implementado (`RegistroEnergia.sol`; cancelamento de cobrança não paga, sem estorno) |
| 9 | Testes automatizados com Foundry | Implementado (`contracts/test/RegistroEnergia.t.sol`) |
| 10 | Oracle que recebe, valida e encaminha leituras | Implementado (`services/oracle`) |
| 11 | Hashes de firmware e de medições on-chain | Parcial: `hashDados` das medições on-chain. Hash do firmware e código em execução foram removidos com o OTA; fica só a versão informativa no cadastro, sem atestação |
| 12 | Violação/lacre | Parcial: modelo e trava on-chain; detecção **simulada**, sem sensor físico |
| 13 | Avaliação de integridade, auditabilidade e limitações | Em andamento: só reporte resultados com evidência e método documentados |

**Dentro do escopo:** medição, assinatura, Oracle, contrato, dApps Client/Distributor, leitura consolidada periódica (intervalo fixo, 24 h), tarifa/fatura/pagamento em ETH como demonstração e o portal autenticado da distribuidora (`services/api`). **Fora do escopo / roadmap:** atualização remota de firmware (OTA), cadastro em duas etapas pelo cliente e configuração de Wi-Fi pelo cliente (adiados, sem especificação; o dApp Client não deve ser alterado sem pedido explícito), calibração metrológica, sensor físico de violação, secure element/proteção contra extração física de chaves, blockchain pública ou consenso descentralizado (o Anvil é controlado pelo operador).

`docs/tcc/arquitetura_foundry.md` é a proposta/concepção original, **não** o estado implementado; para comportamento real, prevalecem o código e os READMEs de cada componente.

## Arquitetura do monorepo

```text
ESP32 ──(HTTPS + mTLS, leitura assinada Ed25519)──▶ Oracle ──(tx registrarLeitura)──▶ RegistroEnergia (Anvil)
  │ └─(HTTPS, ativação c/ token)──▶ Oracle :3002                                       ▲
  └─(HTTPS + mTLS, /config-dispositivo: trava de violação)──▶ Oracle :3001                     Client / Distributor ── JSON-RPC ─┘
                                                    (direto no Anvil local; via RPC Gateway na VPS)
Distributor ──(HTTPS /api, cookie de sessão)──▶ API (FastAPI + PostgreSQL) ──(tx de operador, via RPC Gateway)──▶ RegistroEnergia
Distributor ──(carteira do owner: tarifa e operadores)──▶ RegistroEnergia; a API só confere o hash e registra
```

| Componente | Pasta | Responsabilidade | Stack |
|---|---|---|---|
| Contrato | `contracts/` | Fonte da verdade: medidores (com versão informativa do firmware), identidade, Oracles e operadores, leituras, violação, tarifas, cobranças | Solidity, Foundry (`v1.8.5`), forge-std |
| Oracle | `services/oracle/` | Valida identidade/assinatura/dados e publica `registrarLeitura`; sem registro off-chain | TypeScript, viem 2, Vitest 3, Node 24 |
| API | `services/api/` | Login/senha (Argon2id), sessão, perfis (RBAC), relayer do operador, operações e auditoria no PostgreSQL | Python 3.13, FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 18, uv, pytest, ruff, mypy |
| Client | `apps/client/` | Portal do Cliente: medidores, consumo, faturas, pagamento, aceite de troca de titular | React 19, Vite 7, TS 5.9, viem |
| Distributor | `apps/distributor/` | Portal da Distribuidora: login, medidores, tarifa, faturas, operações, carteiras de operador, usuários e auditoria conforme o perfil | React 19, Vite 7, TS 5.9, viem |
| RPC Gateway | `docker/rpc-gateway/` | Proxy com allowlist de métodos JSON-RPC na VPS | Node (`node --test`) |
| Firmware | `firmware/esp32/` | Medição, assinatura, ativação, consulta da trava de violação | PlatformIO (`espressif32@7.1.3`), Arduino, Unity (nativo) |
| Pacotes | `packages/{abi,config,types,ui}` | ABI versionada, config de rede, tipos, design system dos dApps (`@tcc/*`) | TypeScript / JSON / React |
| Infra | `compose*.yaml`, `docker/`, `.github/workflows/` | Compose local (`compose.api.yaml` = overlay da API, só local) e VPS, Caddy (Cloudflare Tunnel opcional), CI e deploy | Docker Compose, GitHub Actions |

Hardware: ESP32-WROOM-32 (DOIT DevKit V1), ZMPT101B (tensão, `GPIO35`), ZMCT103C (corrente, `GPIO34`). Nunca ligue a rede elétrica direto à ESP32.

Cadência: aquisição a cada 5 s; envio ao Oracle por período (24 h por padrão, `INTERVALO_ENVIO_MS`) com o contador cumulativo, mais uma leitura extra imediata em caso de violação; ou seja, 1 transação por medidor por período.

## Critérios e padrões de engenharia

- **Contrato é a autoridade final.** Oracle e UI validam, mas não substituem as regras on-chain.
- **Troca de titular com aviso público.** Com cliente associado, trocar a carteira exige proposta da distribuidora e aviso de 7 dias (ou o aceite do cliente atual no dApp Client): a distribuidora não redireciona as cobranças em silêncio. O intervalo de envio é fixo no firmware (`INTERVALO_ENVIO_MS`, 24 h).
- **Legibilidade > otimização.** Contrato extremamente legível e documentado com NatSpec; sem `assembly` nem bit-shifting. Validação exclusivamente com Foundry; testes positivos e negativos para cada regra.
- **Sem ponto flutuante.** Valores em inteiros de mili-unidades (mV, mA, mW, Wh; `fatorPotencia` × 1000); em TypeScript, `bigint` para valores on-chain, nunca `number`.
- **Escopo enxuto do contrato.** Sem token, NFT ou funcionalidade alheia ao TCC; não armazenar dados desnecessários; histórico relevante não é apagado; mudanças importantes emitem eventos.
- **Camadas com responsabilidades separadas.** Firmware mede e assina; Oracle valida e publica leituras; a API autentica pessoas e executa as operações administrativas como operador; contrato registra e impõe regras. Nenhum componente assume o papel dos outros.
- **Interface não é autorização.** Esconder botão organiza a tela; a API aplica o perfil em cada rota e o contrato impõe o resto.
- **A chave do owner nunca entra na API, no PostgreSQL, no frontend nem no repositório.** Tarifa e operadores são assinados na carteira do owner, no navegador.
- **Honestidade acadêmica.** Descreva limitações explicitamente; não apresente roadmap como implementado nem resultado sem evidência e método.
- **Idioma e estilo.** Código, interfaces, logs, docs, comentários e commits em pt-BR (regra, exceções e mapa antigo→novo em `docs/adr/0012-identificadores-em-portugues.md`); respostas curtas e diretas.

## Comandos

Execute a partir do diretório de cada componente. `contracts/lib/forge-std` é um submódulo git (`git submodule update --init --recursive` se estiver faltando).

| Componente | Build / verificação | Testes completos | Teste único |
|---|---|---|---|
| Contratos | `forge fmt --check && forge build --sizes` | `forge test -vvv` | `forge test --match-test test_RegistrarLeituraEHashCanonico -vvv` |
| Oracle (`services/oracle`) | `npm run typecheck` / `npm run build` | `npm test` | `npm test -- test/validacao.test.ts` |
| Integração Oracle | Anvil efêmero, ex.: `anvil --port 18545` | `ORACLE_URL_RPC=http://127.0.0.1:18545 npm run test:integracao` | `... -- -t "publica leitura normal"` |
| Client / Distributor (`apps/*`) | `npm run build` (executa `tsc --noEmit`) | `npm test` | `npx vitest run src/blockchain/config.test.ts` |
| RPC Gateway (`docker/rpc-gateway`) | — | `npm test` (`node --test`) | `node --test servidor.test.js` |
| Firmware (`firmware/esp32`) | `pio run -e esp32dev` | `pio test -e native` | `pio test -e native -f test_calculo_sensores` |
| API (`services/api`) | `uv sync --frozen && uv run ruff check . && uv run mypy src` | `uv run pytest` (integração exige `TESTE_URL_BANCO` e `TESTE_URL_RPC_ANVIL`, `docs/testes.md` §3) | `uv run pytest tests/unit/test_senhas.py` |
| Compose | `docker compose -f compose.yaml config -q`; local com API: `-f compose.yaml -f compose.api.yaml`; VPS: `-f compose.vps.yaml` | — | — |

- Os testes do Oracle e da API carregam `contracts/out/RegistroEnergia.sol/RegistroEnergia.json`: rode `forge build` em `contracts/` primeiro. A API usa PostgreSQL e Anvil **efêmeros** (banco `*_test` local; Anvil fora da 8545); sem as variáveis a suíte falha.
- As suítes de integração nunca aparecem como puladas: `npm test` carrega só os testes unitários; `npm run test:integracao` (Oracle, Client, Distributor) carrega só a suíte do Anvil e falha sem um nó. Rode-as contra um Anvil efêmero em outra porta, nunca o nó de dev em 8545 (a suíte do Oracle avança o tempo e alterna o automine; a suíte do Distributor cria uma cobrança). Os frontends precisam de `forge build` (as suítes novas implantam o próprio contrato a partir de `contracts/out`) e de implantação + dados iniciais: `cd contracts && URL_RPC=http://127.0.0.1:18546 ARQUIVO_SAIDA=/tmp/r.env sh ../docker/scripts/implantar-contrato.sh`, depois `VITE_URL_RPC_ANVIL` + `VITE_ENDERECO_REGISTRO_ENERGIA`. O CI roda todas elas.
- Após qualquer mudança na interface pública do contrato: `npm run generate --prefix packages/abi` (regenera o `packages/abi/RegistroEnergia.json` versionado), depois atualize chamadas do Oracle e da API (`services/api`: a API recusa um contrato sem `operadoresAutorizados`), `packages/types`, frontends e protocolo do firmware só onde forem afetados.
- Stack local completa: `cp .env.example .env` depois `./docker/scripts/subir.sh` (roda `docker compose down`, recria o Anvil, sobe o PostgreSQL, gera certs de dev, implanta o contrato com os dados iniciais e o relayer de dev autorizado, migra o banco como job explícito e inicia os serviços; o volume do PostgreSQL persiste). O primeiro administrador do portal: `COMPOSE_FILE=compose.yaml:compose.api.yaml docker compose run --rm api python -m tcc_api.cli criar-administrador --usuario <usuario>`. O `subir.sh` publica o Anvil em 8545: pare o `anvil` nativo antes.

## Operação e deploy (VPS)

- **Nunca rode** `docker/scripts/vps-subir.sh` / `implantar-vps.sh` localmente (`--do-zero` apaga o estado da chain). O deploy acontece via `.github/workflows/deploy-vps.yml` em push para `main`, depois que `ci.yml` passa.
- O Foundry está fixado em `v1.8.5` em `compose.yaml` (padrão de `VERSAO_FOUNDRY`), `contracts/Dockerfile` e `ci.yml` (`env.VERSAO_FOUNDRY`); altere todos juntos. A tag `stable` do Docker está atrasada (`1.5.1`). Arquivos de estado do Anvil não são compatíveis entre versões (o 1.8.5 não carrega os do 1.5.1), então mudar a versão na chain persistente da VPS exige `vps-subir.sh --do-zero`.
- A VPS roda a `v0.29.0` desde 2026-11-01 (contrato e banco da migração da `v0.28.0`; registro em `docs/seguranca.md` §4): API e PostgreSQL atrás do Caddy em `/api`, `RegistroEnergia` com o relayer autorizado como operador e o ESP32-001 como medidor 4. O deploy é automático: uma mudança na interface pública do contrato, no protocolo do firmware ou no esquema do banco precisa de migração planejada antes do merge.
- O Anvil da VPS (`--state`) retoma o relógio do último bloco quando o contêiner reinicia e não desconta o tempo parado. Se a chain ficar mais de 5 min atrás do relógio real, o contrato recusa as leituras do ESP32 (`TimestampInvalido`). Depois de um reinício do Anvil, compare `cast block latest` com `date -u` e, se precisar, rode `cast rpc evm_setTime $(date +%s)` dentro do contêiner.
- Um merge para `main` não reimplanta um contrato válido: `vps-decidir.sh` mantém qualquer contrato com bytecode, o `owner()` correto e o getter `proximoIdMedidor()`, sem comparar bytecode. O `EnergyRegistry` da `v0.27.0` não tem esse getter e cai em `implantar:abi-antiga`: o `RegistroEnergia` é implantado na mesma chain, e o antigo continua lá. Fora esse caso, uma mudança na interface pública do contrato quebra o Oracle/dApps da VPS até a migração deliberada descrita em `docs/leitura-consolidada.md` §7 (isso aconteceu na `v0.16.0`). Sinalize isso antes de fazer merge.
- Na VPS, Client, Distributor e RPC Gateway saem pelo Caddy (`docker/caddy/Caddyfile`, portas 80/443, DNS-only; o Cloudflare Tunnel ficou só como alternativa); Oracle (`:3001`/`:3002`) é acessado direto pelos dispositivos. O Anvil não tem porta pública.

## Arquitetura (detalhe)

- **`contracts/src/RegistroEnergia.sol` é a única fonte de verdade**: medidores, chaves públicas Ed25519 de dispositivo, Oracles autorizados, versão informativa do firmware, sequência/timestamp monotônicos, estado de violação, leituras, tarifas, cobranças e pagamentos em ETH. `contracts/test/RegistroEnergia.t.sol` define o comportamento esperado; `script/Implantacao.s.sol` + `DadosIniciais.s.sol` constroem o cenário de demonstração.
- **Oracle** (`services/oracle`, TypeScript + viem) não mantém registro off-chain de dispositivos — lê a identidade do contrato em cada ativação e leitura. `servidor.ts` roda dois listeners HTTPS separados (leituras = só mTLS, ativação = bootstrap autenticado pelo servidor com token de uso único + prova Ed25519 + CSR) e serializa operações por dispositivo. A lógica de validação vive em `validacao.ts`, `autenticacao.ts`, `ativacao*.ts`, `blockchain.ts`. Certificados de cliente são assinados offline (`scripts/assinar-csr-cliente.sh`), não pelo processo do Oracle.
- **API** (`services/api`, Python/FastAPI): autentica os funcionários (Argon2id, cookie `HttpOnly`, CSRF + `Origin` exato), aplica o RBAC (`security/rbac.py`, matriz em `docs/autenticacao-rbac.md`) e executa as 10 funções de operador pelo **relayer** (assina local, só `eth_sendRawTransaction` via RPC Gateway, idempotência por usuário, transação gravada antes do envio, reconciliação sem reassinar). PostgreSQL guarda só o operacional (usuários, sessões, carteiras, operações, auditoria *append-only*); medidores, clientes e cobranças não são espelhados. Tarifa e operadores são governança do owner: assinados no navegador, e a API confere a evidência (`POST /governanca/transacoes`). Migração é job explícito.
- **Pacotes compartilhados** (`packages/abi`, `config`, `types`) são consumidos como deps `file:` (`@tcc/abi`, etc.) pelo Oracle e pelos dois apps. `packages/types` modela structs do contrato com `bigint` — nunca converta valores on-chain para `number`.
- **Frontends:** o **Client** não tem backend e assina com a carteira do cliente. O **Distributor** lê o contrato por JSON-RPC (Anvil local ou RPC Gateway), entra por sessão (`/api`, mesma origem) e pede as escritas à API (`operations/relay.ts`); só tarifa e operadores usam a carteira do owner (`operations/governanca.ts`). Endereço do contrato/RPC vêm de build args `VITE_*`. Verificações de UI não são autorização — a API e o contrato impõem as regras.
- **Firmware**: `main.cpp` orquestra o ciclo de medição e a consulta ao Oracle da trava de violação (`sincronizarConfigDispositivo`, a cada 5 min); `agendador_envio.*` decide quando enviar (intervalo fixo compilado); `identidade.*` (Ed25519) e `identidade_tls.*` (P-256) persistem identidades separadas na NVS; `armazenamento_sequencia.*`, `transporte.*`, `protocolo_ativacao.*` impõem os gates de envio/ativação. Não há OTA: o firmware vem gravado e certificado, e a versão (`VERSAO_FIRMWARE`) é só informativa.

## Invariantes entre componentes

- **Dois hashes distintos**: firmware e Oracle assinam/verificam SHA-256 de texto canônico (campos separados por newline) — implementações pareadas em `firmware/esp32/src/protocolo.cpp` e `services/oracle/src/canonico.ts`, especificação em `docs/protocol/esp32-oracle.md`. Separadamente, o `hashDados` on-chain é `keccak256(abi.encode(...))` para `registrarLeitura`. Ordem dos campos, representação decimal e inclusão de `violacaoDetectada` precisam permanecer idênticas entre as camadas.
- **Duas chaves distintas**: Ed25519 autentica ativação e conteúdo de leitura; o certificado de cliente ECDSA P-256 autentica o TLS. Nunca misture, imprima, transmita ou regenere private keys.
- A identidade da leitura precisa coincidir em três lugares: URI SAN do mTLS (`urn:tcc:dispositivo:<idDispositivo>`), `idDispositivo`/`idMedidor` no JSON e o mapeamento do medidor on-chain. O listener de leituras nunca pode cair para TLS unilateral; nunca use `WiFiClientSecure::setInsecure()`.
- `chavePublica == bytes32(0)` significa não provisionado; o provisionamento é único (reset de dev = contrato novo + limpeza da NVS do ESP32).
- Os modos de firmware são gates deliberados: `TESTE_SENSOR` nunca assina/envia; `SIMULACAO` exercita o protocolo completo; `REAL` só envia quando `calibracaoValida` é true (hoje true, após a calibração de bancada). Mantenha os valores ADC brutos separados dos campos calibrados de `Medicao`.
- `violacaoDetectada` trava on-chain (um `false` depois de `true` é rejeitado); sequência e timestamp precisam aumentar estritamente.
- `energiaWh` é um contador cumulativo que nunca diminui (firmware persiste na NVS; o contrato rejeita decréscimo via `Medidor.ultimaEnergiaWh`). O faturamento cobra `energiaWh(final) − energiaWh(inicial)` entre duas leituras.

## Postura de segurança (resumo)

| Protegido hoje | Pendente (roadmap) |
|---|---|
| mTLS + assinatura Ed25519 por leitura | Calibração metrológica (hoje só de bancada) |
| Anti-replay (`sequencia` persistente e crescente) | Sensor físico de violação |
| Ativação com token de uso único + prova de posse | Integridade do firmware instalado (sem OTA: depende da certificação e da gravação física) |
| Regras e trava de violação impostas pelo contrato | Atestação da versão do firmware (hoje só informada no cadastro) |
| Troca de titular com aviso público de 7 dias (ou aceite do cliente atual) | Proteção contra extração física das chaves (NVS não é secure element) |
| Portal: Argon2id, sessão opaca, CSRF/origem, RBAC na API, auditoria append-only, operador revogável | MFA; chave do relayer é quente; **chave do owner ainda na VPS** (a API não a recebe) |
| Reenvio idempotente (timeout não duplica transação) | RPC Gateway sem autenticação (há limite por IP) |

## Segredos e arquivos gerados

Nunca commite `.env`, `.docker/vps.env`, `.docker/api.env`, `.docker/api/relayer.key`, diretórios de cert/chave, dados de token/CSR de ativação, ou `src/segredos.h`, `src/ca_tls.h` do firmware (use os templates `*.example*`; só certs públicos de CA). Nunca coloque senha de banco ou chave do relayer em `docs/` nem em exemplos: o CI procura `NOME=valor` desses segredos. O CI falha com arquivos sensíveis versionados e valores parecidos com segredos. `ORACLE_CHAVE_PRIVADA` localmente é só a conta de dev #0 do Anvil.

## Mapa da documentação

| Documento | Quando consultar |
|---|---|
| `README.md` | Visão geral, execução local, CI/CD, troubleshooting |
| `CONTRIBUTING.md` | Guia de desenvolvimento: padrões, comandos e checklist para componentes críticos |
| `docs/arquitetura.md` | Fluxos implementados com diagramas Mermaid (ativação, leitura, cobrança) e máquinas de estados |
| `docs/seguranca.md` | Postura de segurança, achados da auditoria (B1–B9) e pendências |
| `docs/resumo-projeto.md` | Material de estudo: eletricidade, medição, segurança, faturamento |
| `docs/estudo-consumo-familias.md` | Estudo de caso: um mês de três famílias (baixo, moderado, alto consumo): transações, gás medido, taxas de rede, comunicação e escala |
| `docs/estudo-familia-l2-chain-propria.md` | Projeção de uma família em L2 pública versus chain própria da distribuidora: custo, escala, confiança e âncora pública |
| `docs/apresentacao-orientador.md` | Resumo curto para o orientador: funcionalidades existentes e a ameaça de segurança que cada uma trata |
| `docs/autenticacao-rbac.md`, `docs/api.md`, `docs/banco-de-dados.md` | Login/sessão/perfis; endpoints e operações on-chain; PostgreSQL |
| `docs/carteiras-e-relayer.md`, `docs/seguranca-portal.md` | Papel de operador, relayer, custódia; ameaças do portal |
| `docs/testes.md`, `docs/desenvolvimento.md`, `docs/implantacao-e-migracao.md`, `docs/manutencao.md`, `docs/rastreabilidade.md`, `docs/adr/` | Resultados reais de testes; ambiente local; migração da VPS; como estender; requisito → código → teste; decisões |
| `docs/tcc/arquitetura_foundry.md` | Concepção original e especificação funcional do contrato (proposta, não estado) |
| `docs/protocol/esp32-oracle.md` | Protocolo e serialização canônica ESP32 ↔ Oracle |
| `docs/leitura-consolidada.md` | Leitura periódica (`v0.16.0`), migração da VPS |
| `docs/contrato-inteligente.md` | Revisão do `RegistroEnergia`: papéis, armazenamento, fluxos, invariantes e limitações |
| `contracts/README.md`, `services/oracle/README.md`, `services/api/README.md`, `firmware/esp32/README.md` | Detalhes por componente |
| `apps/client/README.md`, `apps/distributor/README.md`, `packages/*/README.md` | dApps e pacotes compartilhados |
| `docker/README.md`, `docker/rpc-gateway/README.md` | Compose, certificados, VPS, Cloudflare Tunnel, RPC Gateway |

## Diretrizes de Arquitetura (Projeto Acadêmico/TCC)
- O código do smart contract deve ser extremamente legível, simples e bem documentado utilizando o padrão NatSpec.
- Priorize a estabilidade e a segurança lógica. **NÃO** aplique otimizações extremas de gas (como blocos `assembly` ou bit-shifting) que prejudiquem a clareza e a explicação do código.
- Para a validação, utilize exclusivamente a infraestrutura do Foundry.
