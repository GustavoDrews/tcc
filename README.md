# TCC — Medição de energia com ESP32, Oracle e blockchain

**Release de referência:** `v0.19.0` — redesign dos dApps (design system `@tcc/ui`), recibo e QR code de pagamento, equivalente informativo em R$ e tarifa em R$/kWh. A interface pública do `EnergyRegistry` não muda desde a `v0.16.0` (leitura consolidada periódica, [`docs/leitura-consolidada.md`](docs/leitura-consolidada.md)); a VPS foi migrada para esse contrato em 2026-10-17.

**Em desenvolvimento (branch `feat/ota-remoto`):** atualização remota de firmware controlada on-chain com consentimento do cliente: propostas de versão e de intervalo de envio, decisão no Portal do Cliente, exceção de segurança com 7 dias de aviso, rollback automático e versão em execução registrada ([`docs/ota-remoto.md`](docs/ota-remoto.md)). **Altera a interface pública do `EnergyRegistry`**: a VPS precisa da migração deliberada antes do merge.

**Tipo de projeto:** protótipo acadêmico com ambiente local em Anvil e deployment demonstrativo em VPS.

## 1. Visão geral

O projeto investiga como registrar medições de energia de forma verificável usando um medidor baseado em ESP32, um Oracle e um contrato Solidity. A ESP32 coleta ou simula medições continuamente, mantém um contador cumulativo de energia persistido e envia ao Oracle um resumo assinado com Ed25519 por período (24 h por padrão, configurável), além de uma leitura imediata quando detecta tamper; assim a escrita on-chain cai para uma transação por medidor por período. O Oracle valida identidade, assinatura e regras da aplicação antes de publicar uma transação em `EnergyRegistry`. Client e Distributor consultam o mesmo contrato por JSON-RPC.

A blockchain preserva os dados recebidos e as regras de registro; ela não prova que o sensor foi instalado corretamente, que a leitura física está calibrada ou que um dispositivo não foi adulterado. Essas limitações são parte do escopo experimental, não garantias fornecidas pela blockchain.

## 2. Arquitetura

```mermaid
flowchart LR
  ESP32 -->|HTTPS/mTLS: leituras| Oracle
  ESP32 -->|HTTPS: enrollment| Oracle
  Oracle -->|transação assinada| Registry[EnergyRegistry]
  Registry --> Anvil[Anvil / EVM]
  Client[Client] -->|JSON-RPC| Gateway[RPC Gateway]
  Distributor[Distributor] -->|JSON-RPC| Gateway
  Gateway --> Anvil
  ESP32 -->|HTTPS/mTLS: configuração remota| Oracle
  ESP32 -->|HTTPS: binário por versão| OTA[OTA]
```

Na VPS, o acesso às aplicações e ao RPC passa pelo Cloudflare Tunnel. Oracle e OTA são acessados diretamente pelos dispositivos:

```text
Internet -> Cloudflare Tunnel
  ├── client.<domínio>      -> Client
  ├── distributor.<domínio> -> Distributor
  └── rpc.<domínio>         -> RPC Gateway -> Anvil (sem porta pública)

ESP32 -> oracle.<domínio>:3001 (leituras mTLS)
ESP32 -> oracle.<domínio>:3002 (bootstrap de enrollment HTTPS)
ESP32 -> ota.<domínio>:3443 (HTTPS)
```

## 3. Componentes

| Componente | Responsabilidade e limites |
|---|---|
| `EnergyRegistry` | Autoridade on-chain para medidores, identidade Ed25519 provisionada, Oracles, firmware, leituras, tamper, tarifas e cobranças. Não lê sensores nem armazena binários. |
| Oracle | Recebe leituras por mTLS e enrollment por listener HTTPS separado; consulta identidade no contrato, verifica certificados/assinaturas e envia transações via viem. Não mantém registry de dispositivos. |
| OTA | Serviço Python com HTTPS que distribui binários por versão (`/firmware/<versão>.bin`). Não decide nada: versão alvo e SHA-256 vêm do contrato. |
| Firmware ESP32 | Implementa medição/modos, identidades Ed25519 e TLS P-256 separadas, sequência persistente, protocolo canônico, comunicação Oracle e cliente OTA. |
| Client | Portal do Cliente (React/TypeScript): medidores, consumo mensal, cobranças, pagamento com a carteira, segunda via/recibo e decisão sobre atualizações do medidor. |
| Distributor | Portal da Distribuidora (React/TypeScript): medidores, catálogo e propostas de firmware/intervalo, tarifa e cobranças em lote, com a carteira injetada. |
| Pacotes `@tcc/*` | `abi`, `config` e `types` compartilhados por Oracle e dApps; `ui` é o design system dos dApps (marca Lumen, componentes, gráficos, cotação ETH/BRL). |
| RPC Gateway | Proxy de allowlist entre navegadores e Anvil na VPS; não expõe os métodos administrativos do nó. |
| Anvil | Nó EVM usado no desenvolvimento e na demonstração VPS; chain ID `31337`, não é uma blockchain pública. |
| Docker Compose | Orquestra ambiente local e, com override, serviços da VPS. |
| Cloudflare Tunnel | Publica Client, Distributor e RPC Gateway; configuração de ingress/domínios é gerenciada no dashboard Cloudflare. |
| GitHub Actions | Executa CI e, após CI bem-sucedido em `main`, deployment automatizado via SSH para o ambiente `production`. |

## 4. Estrutura do repositório

```text
.
├── .github/workflows/  # CI e deployment VPS
├── apps/
│   ├── client/         # dApp do cliente
│   └── distributor/    # dApp da distribuidora
├── contracts/          # Solidity, scripts, testes Foundry e forge-std submodule
├── docker/             # RPC Gateway, scripts operacionais e documentação Compose
├── docs/               # Protocolo e material de arquitetura acadêmica
├── firmware/esp32/     # Firmware PlatformIO, testes e documentação do hardware
├── packages/           # ABI, configuração não secreta, tipos e design system (ui)
├── services/
│   ├── oracle/         # Serviço TypeScript, enrollment, validação e testes
│   └── ota/            # Servidor Python, publicação de firmware e testes
├── compose.yaml        # Ambiente local
└── compose.vps.yaml    # Override da VPS
```

## 5. Requisitos

**Ambiente local com Docker:** Git com suporte a submodules, Docker Engine e Docker Compose v2. O Compose constrói serviços e contratos; Node.js, Foundry e Python no host não são necessários para o fluxo Docker.

**Desenvolvimento/testes por componente:** Node.js 24 e npm para Client, Distributor, Oracle e RPC Gateway; Foundry para contratos e Anvil; Python 3 para OTA; PlatformIO CLI ou extensão PlatformIO para firmware. Testes de integração (Oracle, Client, Distributor) requerem um Anvil efêmero em outra porta (ex.: `18545`), nunca o Anvil da stack em `8545` (ver §15).

**Demonstração de carteira:** navegador com MetaMask ou carteira EIP-1193 compatível.

**Firmware físico:** placa ESP32-WROOM-32 compatível com DOIT ESP32 DEVKIT V1, sensores condicionados ZMPT101B e ZMCT103C, alimentação e isolamento elétrico apropriados. Não conecte tensão de rede diretamente à ESP32.

**VPS:** Docker/Compose, DNS/firewall configurados, Cloudflare Tunnel e secrets de deployment do GitHub Environment `production`. Nenhum valor secreto deve ser copiado para este repositório.

## 6. Instalação e execução local

Clone incluindo `forge-std`:

```sh
git clone --recurse-submodules https://github.com/GustavoDrews/tcc.git
cd tcc
cp .env.example .env
```

Para o ambiente local, `ORACLE_PRIVATE_KEY` deve ser a chave de desenvolvimento da conta #0 do Anvil, usada somente na chain local. Nunca use uma chave de produção. O Docker README explica a configuração, serviços, certificados de desenvolvimento e carteira.

Depois de configurar o arquivo local ignorado pelo Git:

```sh
./docker/scripts/up.sh
```

O script recria o Anvil local, gera certificados de desenvolvimento, faz deploy e seed do contrato, gera configuração local e sobe os serviços com healthchecks. **Não use esse script na VPS.** Ele executa `docker compose down` no contexto local antes de iniciar.

| Serviço local | URL/porta |
|---|---|
| Client | <http://127.0.0.1:5173> |
| Distributor | <http://127.0.0.1:5174> |
| Anvil RPC | <http://127.0.0.1:8545> |
| Oracle readings mTLS | `https://127.0.0.1:3001/readings` |
| Oracle enrollment HTTPS | `https://127.0.0.1:3002/enrollment` |
| OTA | <https://127.0.0.1:3443> |

MetaMask local: RPC `http://127.0.0.1:8545`, chain ID `31337`, moeda `ETH`. Use somente contas de desenvolvimento do Anvil.

Instruções completas de execução, certificados e troubleshooting: [`docker/README.md`](docker/README.md).

## 7. Client

Client (**Portal do Cliente**) consulta medidores associados à carteira, leituras, consumo mensal (fuso `America/Sao_Paulo`) e cobranças; pagamentos são enviados pela carteira conectada. Cada cobrança tem segunda via no formato de fatura (Ref. MM/AAAA, leitura anterior/atual, vencimento) com QR code de pagamento EIP-681 quando em aberto, e recibo (data, carteira pagadora e hash da transação, via evento `BillPaid`) quando paga; não é boleto. Valores de cobrança aparecem em ETH (valor devido) com um equivalente informativo em R$ pela cotação pública do CoinGecko ([`packages/ui/README.md`](packages/ui/README.md#cotação-ethbrl-equivalente-informativo)). Na página **Atualizações**, o cliente aprova ou recusa, com a própria carteira, as mudanças de firmware e de intervalo de envio propostas pela distribuidora (atualizações de segurança: não recusáveis, aplicáveis após 7 dias de aviso). Não há backend próprio nem banco de dados. O app usa a chain ID `31337` e endereço do contrato fornecidos no build.

Para desenvolvimento isolado, siga [`apps/client/README.md`](apps/client/README.md), configure `VITE_ANVIL_RPC_URL` e `VITE_ENERGY_REGISTRY_ADDRESS`, então execute `npm ci`, `npm test`, `npm run build` e `npm run dev` em `apps/client/`. Builds Docker recebem a configuração por argumentos `VITE_*`.

## 8. Distributor

Distributor (**Portal da Distribuidora**) lê e administra medidores, dispositivos, firmware, tarifas e cobranças por meio do contrato e da carteira conectada. A UI não substitui autorização: `EnergyRegistry` valida o owner e as regras on-chain. Inclui assistente de tarifa em R$/kWh (referência R$ 0,98) que sugere o valor em wei/Wh para o owner revisar antes do `setTariff`, e emissão de cobrança individual ou em lote por mês de referência. A página **Firmware dos medidores** mantém o catálogo de versões (com notas públicas) e envia propostas de versão e intervalo aos clientes ([`docs/ota-remoto.md`](docs/ota-remoto.md)). Totais e cobranças mostram o equivalente informativo em R$; a tarifa e as cobranças continuam em wei/ETH.

Desenvolvimento isolado e testes: [`apps/distributor/README.md`](apps/distributor/README.md). No Compose local, a aplicação fica na porta `5174`.

## 9. Contrato e blockchain

`contracts/src/EnergyRegistry.sol` é a fonte da verdade Solidity. `forge-std` é submodule obrigatório. Scripts de deploy/seed para demonstração estão em `contracts/script/`; os testes de comportamento estão em `contracts/test/`.

```sh
cd contracts
forge fmt --check
forge build --sizes
forge test -vvv
```

ABI pública versionada em `packages/abi/EnergyRegistry.json` é gerada com `npm run generate --prefix packages/abi` após alterações de interface.

O seed local cria 3 medidores (contas Anvil 1–3 = clientes A, B, C) com consumo mensal residencial (~130–220 kWh), faturas históricas pagas e cobranças pendentes, com tarifas de 81×10⁹ e 86×10⁹ wei/Wh (~R$ 0,98 e ~R$ 1,04/kWh na cotação de out/2026). Detalhes: [`contracts/README.md`](contracts/README.md#seed-local).

## 10. Oracle, autenticação e protocolo

- `POST /readings` na porta `3001`: listener HTTPS que exige certificado cliente confiável (mTLS). O Oracle confere identidade do URI SAN, identidade on-chain, associação entre `deviceId`/`meterId`, assinatura Ed25519, validade dos dados e estado atual do medidor antes de enviar transação.
- `POST /enrollment` na porta `3002`: listener HTTPS separado, bootstrap com token temporário e prova Ed25519/CSR; certificado de cliente é emitido fora do processo Oracle.
- Certificado TLS ECDSA P-256 e chave Ed25519 têm finalidades distintas. O Oracle lê a identidade atual no contrato, sem registry/cache off-chain.
- Firmware e Oracle compartilham serialização canônica assinada: SHA-256 dos campos textuais ordenados por newline. O `dataHash` on-chain é distinto: `keccak256(abi.encode(...))`.

Documentação e comandos detalhados: [`services/oracle/README.md`](services/oracle/README.md) e [protocolo ESP32–Oracle](docs/protocol/esp32-oracle.md).

## 11. OTA

A distribuidora registra e libera versões de firmware pelo dApp (SHA-256 do binário e notas públicas) e **propõe** versão e intervalo de envio a cada medidor. Com cliente associado, nada muda sem a **aprovação do cliente** no dApp Client; a única exceção são as atualizações de segurança, aplicáveis após 7 dias de aviso público. O contrato impõe essas regras. A cada 5 min o ESP32 consulta `POST /device-config` no Oracle (mTLS), que devolve a configuração lida do contrato e registra on-chain a versão em execução (`reportRunningFirmware`). Se a versão alvo for diferente, o ESP32 baixa `GET /firmware/<versão>.bin` do OTA e só instala se o SHA-256 coincidir com o hash on-chain. Uma imagem nova que não alcança o Oracle em 10 min volta automaticamente para a anterior (rollback do bootloader). Downgrade abaixo do `securityVersion` é recusado pelo contrato e pelo dispositivo.

Limites: o binário não é assinado (Secure Boot não ativo), o hash chega via Oracle e a versão em execução é autodeclarada. Fluxo, demonstração e limitações: [`docs/ota-remoto.md`](docs/ota-remoto.md); servidor: [`services/ota/README.md`](services/ota/README.md).

## 12. Firmware ESP32

Build principal: `cd firmware/esp32 && pio run -e esp32dev`; testes nativos: `pio test -e native`. A aplicação oferece `SENSOR_TEST`, `SIMULATION` e `REAL`; envio em modo `REAL` exige `calibrationValid=true`, atualmente não habilitado. Tamper é simulado por software; ainda não há sensor físico de lacre.

Antes de compilar, ajuste o template seguro de configuração local e gere/instale somente certificados públicos de CA. O firmware requer TLS validado, mTLS para leituras e não faz fallback para TLS unilateral. Detalhes de hardware, pinagem, calibração, enrollment e gravação: [`firmware/esp32/README.md`](firmware/esp32/README.md).

## 13. RPC Gateway

Na VPS, navegador acessa `https://rpc.<domínio>` através de Cloudflare Tunnel e RPC Gateway, nunca diretamente a Anvil. O Gateway encaminha somente métodos em allowlist, limita corpo/batch, aplica CORS às origens web configuradas e formatos de extensões de navegador, e bloqueia métodos administrativos/contas desbloqueadas. Transações de carteira usam `eth_sendRawTransaction`; a assinatura ocorre na carteira.

O Gateway não implementa autenticação de usuário nem rate limit. Ele reduz a superfície exposta do nó, mas não é uma garantia contra abuso de tráfego.

## 14. VPS, Cloudflare e deployment

O override de produção é `compose.vps.yaml`. `./docker/scripts/vps-up.sh` é o comando operacional de deploy na VPS e mantém o estado persistido do Anvil; `--fresh` é destrutivo e exige confirmação. **Não execute esses scripts neste fluxo de auditoria local.**

Por padrão, Cloudflare Tunnel publica `client.gustavodrews.dev`, `distributor.gustavodrews.dev` e `rpc.gustavodrews.dev`. `oracle.gustavodrews.dev` (portas 3001/3002) e `ota.gustavodrews.dev:3443` são DNS-only, sem proxy/Tunnel; firewall da VPS precisa permitir os endpoints necessários. Hostnames/ingress do Tunnel são configurados no dashboard Cloudflare.

### CI/CD

- `.github/workflows/ci.yml`: pull requests para `main`, execução manual e chamada reutilizável pelo deploy; valida contratos, Gateway, apps, Oracle, OTA, Compose, imagens e padrões de secrets.
- `.github/workflows/deploy-vps.yml`: push em `main` e execução manual; chama CI, depois deployment protegido pelo Environment `production`, com SSH e smoke tests externos. Concurrency impede deploys simultâneos para `production`.
- Secrets `VPS_HOST`, `VPS_USER`, `VPS_SSH_PRIVATE_KEY` e `VPS_KNOWN_HOSTS` são configurados no GitHub Environment. Mnemonic do Anvil, chave do Oracle e token Cloudflare permanecem somente na configuração local da VPS.
- Não há rollback automático. O deployment e o estado da chain são operações distintas; revise o processo antes de qualquer ação operacional.

Detalhes, persistência, domínio, portas, certificados, firewall e troubleshooting: [`docker/README.md`](docker/README.md).

## 15. Testes e verificações

| Área | Comando principal |
|---|---|
| Contratos | `cd contracts && forge fmt --check && forge build --sizes && forge test -vvv` |
| RPC Gateway | `cd docker/rpc-gateway && npm test` |
| Client | `cd apps/client && npm ci && npm test && npm run build` |
| Distributor | `cd apps/distributor && npm ci && npm test && npm run build` |
| Client/Distributor integração | `forge build` em `contracts/`, Deploy + Seed num Anvil efêmero (`cd contracts && RPC_URL=http://127.0.0.1:18546 OUTPUT_FILE=/tmp/r.env sh ../docker/scripts/deploy-seed.sh`), depois `npm run test:integration` com `VITE_ANVIL_RPC_URL` e `VITE_ENERGY_REGISTRY_ADDRESS` (um Anvil por app: o Distributor cria cobrança e o Client paga a Bill #13) |
| Oracle | `cd services/oracle && npm ci && npm run typecheck && npm test` |
| Oracle integração | `cd services/oracle && ORACLE_RPC_URL=http://127.0.0.1:18545 npm run test:integration` (Anvil efêmero; a suíte faz o próprio deploy, avança o relógio e desliga o automine — não use o Anvil da stack) |
| OTA | `cd services/ota && python3 test_server.py` |
| Firmware | `cd firmware/esp32 && pio test -e native` (inclui a simulação de 30 dias do agendador) |
| Compose | `docker compose -f compose.yaml config -q` e `docker compose -f compose.yaml -f compose.vps.yaml config -q` |

As suítes de integração não aparecem como "skipped": `npm test` só carrega testes unitários (incluindo os de `packages/ui`) e `npm run test:integration` falha se não houver nó acessível. Nos dApps, as suítes novas implantam o próprio `EnergyRegistry` a partir de `contracts/out`, e a de cotação usa um provedor HTTP local, sem Internet. Todas rodam no CI (`.github/workflows/ci.yml`), que publica relatório JUnit e log do Anvil como artefato. Passo a passo e roteiro manual em hardware: [`docs/leitura-consolidada.md`](docs/leitura-consolidada.md).

O CI também constrói imagens Docker e verifica arquivos sensíveis e workflows. Os testes de integração com hardware, Tunnel real e VPS são manuais; não são substituídos por testes unitários.

## 16. Segurança e limites

- Nunca versionar `.env`, `.docker/vps.env`, chaves privadas, mnemonic, tokens de Tunnel, chaves CA, certificados locais de dispositivo, dados de enrollment ou `src/secrets.h`.
- ESP32 usa Ed25519 para autenticar conteúdo/enrollment e ECDSA P-256 separado para mTLS. NVS não é armazenamento resistente a extração física.
- Leituras exigem certificado mTLS e assinatura Ed25519; isso autentica a origem/inteireza do payload dentro das premissas de confiança, mas não comprova precisão física da medição.
- Secure Boot V2 está preparado no build, mas não ativado em eFuse. OTA recusa versão não superior no fluxo normal, mas essa comparação não é anti-rollback resistente a adulteração; não há assinatura de firmware verificada pelo dispositivo nem rollback por falha de boot. TLS e hash não protegem contra servidor comprometido.
- Calibração final e validação metrológica estão pendentes; modo `REAL` permanece bloqueado. Tamper é simulado, não detectado por sensor físico.
- VPS executa Anvil com chain ID `31337`, controlado pelo operador e persistido em volume; não é Ethereum pública, testnet independente ou consenso descentralizado.
- RPC Gateway não tem autenticação nem rate limiting; a rede depende da configuração do Tunnel/firewall e dos filtros do Gateway.
- Cobranças e pagamentos são demonstração com ETH nativo no contrato; sequência de leituras com contador de energia regressivo não gera consumo faturável.
- O equivalente em R$ vem da cotação pública do CoinGecko (sem chave, rate limit por IP) e é só informativo: não entra em transações nem é registrado on-chain. O navegador expõe o IP ao provedor.

## 17. Troubleshooting

- **Submodule ausente:** execute `git submodule update --init --recursive`.
- **Docker indisponível/permissão negada:** confirme Docker Engine, Compose v2 e acesso do usuário ao socket.
- **Porta local ocupada:** verifique portas `8545`, `3001`, `3002`, `3443`, `5173` e `5174`; não altere portas de produção para resolver conflito local.
- **Client/Distributor sem contrato:** confirme endereço retornado pelo deploy local e reconstrua a aplicação após alterar `VITE_ENERGY_REGISTRY_ADDRESS`.
- **Carteira não conecta:** confira chain ID `31337`, endpoint RPC e conta certa; limpar/reconectar dados da atividade da rede local pode ser necessário após reiniciar Anvil.
- **Oracle rejeita TLS:** confira horário NTP, SAN/hostname, CA pública instalada e certificado de cliente; leituras não aceitam fallback sem mTLS.
- **Enrollment pendente:** token expira e é de uso único; confira associação do meter, validade do CSR e emissão/importação do certificado cliente.
- **OTA indisponível:** confirme `services/ota/firmware/<versão>.bin`, certificados no diretório/volume correto, URL/SAN e se o SHA-256 registrado no dApp é o do binário publicado (`SHA-256 mismatch` no serial).
- **MetaMask na VPS:** confira `https://rpc.<domínio>`, CORS/origin e ingress do Tunnel; Anvil não deve ter porta pública.
- **CI/deploy/SSH:** consulte logs do workflow, Environment `production`, host key conferida e secrets de SSH. Não copie valores de secrets para logs ou documentação.

## 18. Limitações, roadmap e contexto acadêmico

O projeto implementa o fluxo ponta a ponta e a camada de demonstração, mas ainda depende de calibração física validada, sensor físico de tamper, ativação e avaliação de Secure Boot, proteção de chaves e firmware OTA assinado (o rollback automático e o anti-rollback por `securityVersion` existem, mas sem Secure Boot e com o piso na NVS). Experimentos e resultados físicos só devem ser reportados quando tiverem evidência e método documentados.

No contexto acadêmico, separar: problema de confiança em medição física → proposta com dispositivo assinado, Oracle e registro auditável → arquitetura → implementação → experimentos reproduzíveis → resultados observados → limitações. A blockchain registra o que o Oracle submete; não resolve sozinha o Oracle Problem nem certifica a origem física do valor.

Material de projeto e evolução: [`docs/tcc/arquitetura_foundry.md`](docs/tcc/arquitetura_foundry.md). A documentação operacional por componente e o código atual prevalecem para descrever comportamento implementado.

Roadmap já registrado no firmware inclui calibração, sensor físico de tamper, proteção de chaves, ativação de Secure Boot, Flash Encryption, assinatura do binário OTA e anti-rollback em eFuse.

## 19. Licença e versão

Não há arquivo de licença versionado; nenhuma licença é declarada neste repositório.

`v0.19.0` é a tag de referência desta revisão (`v0.17.0`–`v0.19.0` mudam só dApps, `packages/ui`, seed e CI). A `v0.16.0` alterou a interface pública do `EnergyRegistry` (`Meter.lastEnergyWh`, evento `EnergySummaryRecorded`); ambientes que ainda rodam o contrato da `v0.15.0` precisam da migração descrita em [`docs/leitura-consolidada.md`](docs/leitura-consolidada.md#7-migração-deliberada-só-com-autorização-explícita).
