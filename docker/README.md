# Infraestrutura Docker (local e VPS)

Sobe Anvil, implantação e dados iniciais do `RegistroEnergia`, Oracle, Client, Distributor e — no ambiente **local** — a API do portal com PostgreSQL (`compose.api.yaml`). ESP32 e MetaMask continuam fora dos containers.

## Pré-requisitos
- Docker + Docker Compose v2, Git (clone com submódulos: `git clone --recurse-submodules` ou `git submodule update --init`; `contracts/lib/forge-std` é necessário).
- Nenhum Node/Python/Foundry no host.

## Início rápido
```sh
cp .env.example .env        # preencha ORACLE_CHAVE_PRIVADA
./docker/scripts/subir.sh
```
`subir.sh` faz, nesta ordem: `docker compose down` → Anvil e PostgreSQL (healthy) → `certs-init` → `contracts-init` (Implantacao.s.sol + DadosIniciais.s.sol, grava `.docker/local.env`; o DadosIniciais autoriza o relayer de desenvolvimento como operador) → lê o endereço → exporta `ENDERECO_REGISTRO_ENERGIA` → **migração do banco** (job `migrate`, perfil `init`) → build dos frontends, Oracle e API → `docker compose up -d --wait`. Ele define `COMPOSE_FILE=compose.yaml:compose.api.yaml`.

`ORACLE_CHAVE_PRIVADA`: chave da conta #0 do Anvil (a mesma que o `DadosIniciais.s.sol` autoriza como Oracle). Os containers sobem o Anvil com contas padrão; a chave é pública e só serve para teste local. Obtenha-a em `docker compose logs anvil` (ou na documentação do Anvil). Ela fica só no `.env` (ignorado pelo Git).

## Serviços e portas (publicadas em `127.0.0.1` por padrão)
| Serviço | Host | Container | Observação |
|---|---|---|---|
| anvil | 8545 | 8545 | RPC, chain ID 31337 |
| client | 5173 | 8080 | nginx estático |
| distributor | 5174 | 8080 | nginx estático |
| oracle | 3001 / 3002 | 3001 / 3002 | 3001 readings e device-config (mTLS), 3002 ativação |
| api | — | 8000 | **sem porta publicada**: o nginx do distributor repassa `/api/` (rede interna `apinet`) |
| postgres | — | 5432 | **sem porta publicada** (rede interna `dbnet`); dados no volume `tcc_postgres-data` |
| rpc-gateway | — | 8080 | só o overlay local; é o único RPC que a API enxerga |

Para o ESP32 acessar o Oracle pela LAN: `HOST_PUBLICACAO=0.0.0.0` no `.env` (e regenere certs com SAN do seu IP, ver abaixo).

## Portal autenticado: API, PostgreSQL e segredos locais (`compose.api.yaml`)

Overlay **só local** (não combine com `compose.vps.yaml`: a VPS tem a própria definição da API, mais abaixo, ainda não executada: `docs/implantacao-e-migracao.md`). Redes: a `api` **não** entra na rede `tcc` (onde o Anvil tem contas desbloqueadas); ela só alcança o `rpc-gateway` e o `postgres`, por redes internas sem saída externa. O `distributor` entra também na rede da API e usa `docker/nginx/distributor.conf` (proxy `/api/`, resolvedor preguiçoso, `X-Forwarded-For` substituído).

O `subir.sh` gera, em `.docker/` (ignorado pelo git): `api.env` (senhas do PostgreSQL e dos dois papéis `tcc_migrador`/`tcc_app`, criados por `docker/postgres/init-roles.sh` na criação do volume) e `api/relayer.key` (a conta #4 do Anvil padrão, pública, sem valor real; entra no container como segredo `relayer_key`). Apagar `api.env` exige apagar também o volume (`docker volume rm tcc_postgres-data`).

```sh
# primeiro administrador (a senha é pedida no terminal)
COMPOSE_FILE=compose.yaml:compose.api.yaml docker compose run --rm api python -m tcc_api.cli criar-administrador --usuario <usuario>
# estado e migração
COMPOSE_FILE=compose.yaml:compose.api.yaml docker compose ps
COMPOSE_FILE=compose.yaml:compose.api.yaml docker compose --profile init run --rm migrate
```

O healthcheck da API usa `/readyz` (banco, migrações, papel não superusuário, RPC, contrato com `operadoresAutorizados`, relayer autorizado). Se ele ficar `unhealthy`, veja `docs/desenvolvimento.md` §5.

## Rede: navegador vs. containers
- Navegador/MetaMask → `http://127.0.0.1:8545` (valor de `VITE_URL_RPC_ANVIL`, embutido no build).
- Containers (Oracle etc.) → `http://anvil:8545` (rede Docker `tcc`). Nunca use `127.0.0.1` dentro de containers.

## Endereço do RegistroEnergia
Vem do deploy daquele ambiente; nunca é fixo. Fica em `.docker/local.env` (ignorado pelo Git, sem chaves). `VITE_*` é embutido no build (não é segredo e não é lido em runtime): se o contrato for reimplantado, reconstrua os frontends (`./docker/scripts/subir.sh` já faz isso). Para ver: `cat .docker/local.env`.

## MetaMask
Rede personalizada: RPC `http://127.0.0.1:8545`, Chain ID `31337`, moeda ETH. Importe contas de teste do Anvil (Client A/B/C = contas #1, #2, #3; owner = #0, usada no Distributor só para tarifa e operadores). O login do Distributor não usa carteira. Se reiniciar o Anvil, redefina a conta no MetaMask (Configurações → Avançado → Limpar dados da aba de atividade) para zerar nonces.

## Acesso
- Client: http://127.0.0.1:5173
- Distributor: http://127.0.0.1:5174 (login com usuário e senha; a API fica em `/api/`)

## Certificados (somente desenvolvimento)
`certs-init` gera, em volumes nomeados, CA/servidor do Oracle (SAN: `localhost`, `oracle`, `127.0.0.1`) e a Client CA (chave privada em volume `tcc_client-ca`, nunca montada no Oracle). Para outro SAN (ex.: IP da LAN): ajuste `CERT_SAN` em `docker/scripts/gerar-certificados.sh` e `docker compose down -v`. Copie a CA pública para o firmware:
```sh
docker compose run --rm --no-deps -v "$PWD:/out" --entrypoint cp oracle /certs/ca.crt /out/oracle-ca.crt
```
Ativação/CSR: `docker compose exec oracle node dist/src/ativacao-cli.js --id-medidor 1` (a imagem não tem `tsx`, então `npm run ativacao:criar` não funciona nela) (o script de assinatura da Client CA continua offline, fora do runtime do Oracle).

## Sem OTA
O serviço OTA foi removido na `v0.24.0` (o firmware é gravado por USB e certificado). Quem atualiza um ambiente antigo: o `subir.sh` e o `vps-subir.sh` já removem o contêiner órfão (`--remove-orphans`), e o volume `tcc_ota-certs` pode ser apagado à mão (`docker volume rm tcc_ota-certs`), assim como o diretório `services/ota/` local, se ainda existir.

## Operação
```sh
docker compose ps
docker compose logs -f [serviço]
docker compose down            # para tudo (certs preservados)
docker compose down -v         # também apaga volumes (certs, dados do Oracle)
./docker/scripts/subir.sh         # reconstrói do zero (Anvil limpo, novo deploy)
docker compose build --no-cache
```
`docker compose up` direto, sem `subir.sh`, falha por falta de `ENDERECO_REGISTRO_ENERGIA`.

## Troubleshooting
- `permission denied ... docker.sock`: adicione seu usuário ao grupo `docker`.
- `forge-std` ausente no build do contracts-init: `git submodule update --init`.
- Frontend mostra "Configure VITE_ENDERECO_REGISTRO_ENERGIA": rebuild via `subir.sh`.
- Oracle reinicia com "no bytecode": Anvil foi reiniciado sem novo deploy; rode `subir.sh`.
- Oracle sem `ORACLE_CHAVE_PRIVADA`: preencha `.env`.
- MetaMask com nonce/saldo incoerente após reiniciar Anvil: limpe dados da aba de atividade.

---

# VPS (produção)

Mesmo `compose.yaml` + override `compose.vps.yaml`; scripts: `./docker/scripts/vps-subir.sh`. O fluxo LOCAL (`./docker/scripts/subir.sh`) não muda.

## Arquitetura
```text
Internet ─ DNS-only ─> caddy :80/:443 (Let's Encrypt) ─┬─> client:8080
                                                       ├─> distributor:8080
                                                       └─> rpc-gateway:8080 ─> anvil:8545 (não publicado)
ESP32 ─ DNS-only ─> oracle.<domínio>:3001/3002 (mTLS/TLS)
```
**Portal autenticado (PostgreSQL + API).** `compose.vps.yaml` define `postgres`, o job `migrate` (profile `init`) e a `api` em perfil de produção (cookie `__Host-` com `Secure`, origem `https://distributor.<domínio>`, `API_SALTOS_PROXY_CONFIAVEIS=1`, sem `/docs`). O Caddy encaminha só `https://distributor.<domínio>/api/*` para `api:8000` (corpo até 64 KB); `/healthz` e `/readyz` não são públicos. A `api` não entra na rede `tcc` (onde o Anvil tem contas desbloqueadas): ela só alcança o `rpc-gateway` e o `postgres`, por redes internas (`apinet`, `dbnet`). O `vps-subir.sh` gera uma vez, em `.docker/` (ignorado pelo git), `api.env` (senhas do banco, 0600) e `api/relayer.key` (chave do relayer, 0400); deriva o endereço do relayer, define o gás dele se zerado, passa `ENDERECO_RELAYER` ao DadosIniciais (que o autoriza como operador) e roda a migração antes de subir a API. Uma API fora do ar derruba só `/api/*`: o Caddy não depende dela. O primeiro administrador é criado à mão (`docs/implantacao-e-migracao.md` §3). Overlay local equivalente: `compose.api.yaml` (§ acima).

Hostnames (domínio padrão `gustavodrews.dev`, altere com `DOMINIO_PUBLICO`): `client.`, `distributor.`, `rpc.` (Caddy, `docker/caddy/Caddyfile`) e `oracle.`; todos DNS-only (A -> IP da VPS, sem proxy Cloudflare). O Caddy emite e renova os certificados sozinho (desafio HTTP-01 na porta 80), guardados no volume `tcc_caddy-data`. O Cloudflare Tunnel (§2) continua no Compose como alternativa, no profile `tunnel` (desligado por padrão). Cabeçalhos aplicados pelo Caddy: HSTS (sem `includeSubDomains`, porque `oracle` usa a CA própria), `nosniff`, `Referrer-Policy: no-referrer` e, nos dApps, `X-Frame-Options: DENY`, `Permissions-Policy` e CSP (`script-src` com o hash do script de tema inline; o CI confere o hash). Sem o Cloudflare na frente, o RPC Gateway limita as chamadas por IP (ver [`rpc-gateway/README.md`](rpc-gateway/README.md)). Motivo da troca: em 2026-10-22 os IPs do proxy Cloudflare atribuídos ao domínio ficaram inalcançáveis (timeout) a partir de parte das redes brasileiras, residenciais e móveis, enquanto o IP da VPS seguia acessível.

## 1. `.env` da VPS (criado manualmente; nunca versionado)
Chaves (valores nunca aparecem no repositório, nos scripts ou nos logs):
- `ANVIL_MNEMONICO` — mnemonic própria (gere offline, ex.: `cast wallet new-mnemonic`). Nunca use a mnemonic padrão do Anvil.
- `ORACLE_CHAVE_PRIVADA` — chave da conta #0 da mnemonic: `cast wallet private-key --mnemonic "$ANVIL_MNEMONICO" --mnemonic-index 0` (execute no seu terminal, guarde só no `.env`). A conta #0 é owner/distribuidor e Oracle autorizado pelo DadosIniciais; `implantar-contrato.sh` aborta se a chave não corresponder ao owner. Clientes A/B/C = contas #1..#3 da mnemonic.
- Opcional: `COMPOSE_PROFILES=tunnel` + `CLOUDFLARE_TOKEN_TUNEL` (token do Tunnel gerenciado remotamente) para subir o `cloudflared`. Sem o profile, `vps-subir.sh` remove um `cloudflared` antigo e não exige o token.
- `URL_RPC_NAVEGADOR=https://rpc.gustavodrews.dev` (`vps-subir.sh` recusa localhost).
- `HOST_PUBLICACAO` — padrão `0.0.0.0` apenas para o Oracle no modo VPS.
- Opcional: `DOMINIO_PUBLICO`, `VERSAO_CLOUDFLARED`, `VERSAO_FOUNDRY` (padrão `v1.8.5`, o mesmo do CI). Mudar a versão do Foundry na VPS exige `vps-subir.sh --do-zero`: o Anvil 1.8.5 não lê o arquivo de estado gravado pelo 1.5.1 (`SerializableTransactionType`), e um estado incompatível deixa o Anvil reiniciando em loop.

A mnemonic fica apenas no ambiente do container do Anvil (passada ao processo em tempo de execução; visível a quem tem acesso root ao Docker na VPS). Restrinja o acesso ao host e use `chmod 600 .env`.

## 2. Tunnel Cloudflare (dashboard, manual; alternativa, desligado por padrão)
Até 2026-10-23 o `cloudflared` subia sempre; com o túnel apagado no dashboard (`Unauthorized: Tunnel not found`), ele ficava unhealthy e o `up --wait` derrubava todos os deploys depois do incidente de 2026-10-22. Agora só sobe com `COMPOSE_PROFILES=tunnel` no `.env`.
Crie um Tunnel gerenciado remotamente e configure Public Hostnames:
| Hostname | Serviço |
|---|---|
| client.gustavodrews.dev | `http://client:8080` |
| distributor.gustavodrews.dev | `http://distributor:8080` |
| rpc.gustavodrews.dev | `http://rpc-gateway:8080` |
Não use `127.0.0.1`/`localhost` (o `cloudflared` está na rede Docker `tcc`). Crie o registro DNS-only (cinza) `oracle` apontando para o IP da VPS.

## 3. Subir
```sh
./docker/scripts/vps-subir.sh
```
Sequência: Anvil (volume `tcc_anvil-state`, `--state`) → certs com o SAN `oracle.<domínio>` → Implantacao + DadosIniciais **somente se o estado real do Anvil exigir** (ver abaixo) → build (endereço embutido nos frontends) → `up -d --wait`.

### Decisão Implantacao/DadosIniciais (`docker/scripts/vps-decidir.sh`)
O `vps-subir.sh` não confia na existência de `.docker/vps.env`. Responde `manter` (pula Implantacao + DadosIniciais) somente se **todas** as condições valem: endereço salvo válido, `eth_getCode` com bytecode, `owner()` igual à conta #0 atual do Anvil e o getter `proximoIdMedidor()` do `RegistroEnergia`. Caso contrário responde `implantar:<motivo>`, executa Implantacao + DadosIniciais e reescreve `.docker/vps.env`, **sem apagar** o estado do Anvil. Motivos: `primeira-inicializacao`, `endereco-invalido`, `sem-bytecode`, `owner-ilegivel`, `owner-diferente`, `abi-antiga` (o `EnergyRegistry` da `v0.27.0`), `do-zero`. Testes (Anvil real, sem Docker): `./docker/scripts/testar-vps-decidir.sh`.

## 4. Persistência
`docker compose down` + `vps-subir.sh` preserva o estado (Anvil carrega `/state/anvil.json`, regravado a cada 30 s e ao parar; `stop_grace_period: 60s`). Não use `down -v` se quiser manter estado/certs. Um crash pode perder até 30 s de blocos.
- **Preservar**: `./docker/scripts/vps-subir.sh`.
- **Ambiente novo** (única operação destrutiva): `./docker/scripts/vps-subir.sh --do-zero` (pede confirmação, recria o volume do Anvil, remove o endereço salvo e executa Implantacao + DadosIniciais). Trocar `ANVIL_MNEMONICO` com estado existente não recria contas: use `--do-zero`. Reset do ESP32 (NVS) é necessário se o contrato for recriado.
- Backup: `docker run --rm -v tcc_anvil-state:/s -v "$PWD":/b alpine tar czf /b/anvil-state.tgz -C /s .` (contém o estado da chain; guarde com cuidado).

## 5. Certificados (Oracle)
Gerados no primeiro `vps-subir.sh` com CA própria (volumes `tcc_oracle-certs`, `tcc_client-ca`); mTLS e Client CA mantidos. Se já existirem certs com SANs diferentes (ex.: os de desenvolvimento), o `certs-init` falha e pede remoção deliberada dos volumes: **não reutilize certs locais na VPS** (use outra máquina/clone, ou `docker compose down -v`). Copie apenas a `ca.crt` pública para o firmware. O firmware hoje usa nomes configuráveis em `src/segredos.h` (`ORACLE_HOST`, `ORACLE_NOME_SERVIDOR_TLS`): ajuste-os para os hostnames reais (fora do escopo desta infraestrutura).

## 6. rpc-gateway
Proxy JSON-RPC mínimo (`docker/rpc-gateway/`): allowlist de métodos (leitura, estimativa, `eth_sendRawTransaction`, receipts/logs/blocos); bloqueia `anvil_*`, `evm_*`, `debug_*`, `hardhat_*`, `personal_*`, `eth_sendTransaction`, `eth_sign*`, `eth_accounts`; batch suportado (itens bloqueados não chegam ao Anvil); corpo ≤ 100 KB; CORS somente para `https://client.<domínio>` e `https://distributor.<domínio>`. Limite por IP de 1200 chamadas/min (429 acima disso; IP vindo do `X-Forwarded-For` do Caddy). Testes: `cd docker/rpc-gateway && npm test`. Limitação: sem autenticação. Detalhes: [`rpc-gateway/README.md`](rpc-gateway/README.md).

## 7. Portas
| Porta | Exposição na VPS |
|---|---|
| 3001, 3002 (Oracle) | **públicas** (ESP32); libere manualmente no firewall/UFW (não é feito automaticamente) |
| 80/443 (Caddy) | **públicas**: dApps e RPC; a 80 só atende o desafio do Let's Encrypt e redireciona para HTTPS |
| 8545 (Anvil), 5173/5174, 8080 | **não publicadas**; só rede Docker |

URLs: Client https://client.gustavodrews.dev · Distributor https://distributor.gustavodrews.dev · RPC https://rpc.gustavodrews.dev · Oracle https://oracle.gustavodrews.dev:3001 (readings, mTLS) e :3002 (ativação).

MetaMask na VPS: RPC `https://rpc.gustavodrews.dev`, Chain ID `31337`; importe as contas derivadas da **sua** mnemonic. Atenção: Chain ID 31337 é compartilhado com redes locais; use nome de rede distinto.

## 8. Registros DNS (Cloudflare)
Todos **Somente DNS** (nuvem cinza), tipo `A`, apontando para o IP da VPS (`147.79.110.91`):

| Nome | Atende | Porta |
|---|---|---|
| `client`, `distributor`, `rpc` | Caddy | 443 (80 redireciona) |
| `oracle` | Oracle (mTLS e ativação) | 3001, 3002 |

`oracle` **nunca** pode ficar com proxy: o Cloudflare não repassa as portas 3001/3002 e o mTLS exige conexão direta com a VPS. Se `client`/`distributor`/`rpc` voltarem a ter proxy, o Cloudflare passa a falar com o Caddy na 443 (funciona, mas o limite por IP do RPC vê o IP do Cloudflare, não o do usuário, e o bloqueio da §9 volta).

## 9. Incidente de 2026-10-22: proxy Cloudflare inalcançável a partir de redes brasileiras
**Sintoma.** Client, Distributor e RPC davam timeout na rede residencial e no 5G do autor. Na VPS estava tudo saudável, e os logs do nginx não registravam nenhuma das tentativas: a conexão caía antes de chegar ao servidor.

**Diagnóstico** (medido com o Globalping em 12 redes no Brasil):
- 9 redes abriam o site normalmente.
- 3 redes (RL NET em Porto Alegre, Hostinger em Campinas e G-Core em Fortaleza) davam timeout e perdiam 100% do ping para `104.21.84.177` e `172.67.195.115`, os IPs que o proxy Cloudflare atribuiu ao domínio.
- Essas 3 redes alcançavam outro IP do Cloudflare (`104.16.132.229`) e o IP da VPS sem perda.

Nenhum commit entre a `v0.22.1` e a `v0.23.0` mexeu em Compose, nginx, tunnel ou workflows. A causa ficou fora do projeto: rota ou bloqueio desses dois IPs em parte das operadoras. Não foi possível confirmar o motivo, e o plano gratuito do Cloudflare não permite trocar os IPs do domínio.

**Correção.** Os registros `client`, `distributor` e `rpc` passaram a Somente DNS, e o Caddy (`docker/caddy/Caddyfile`) assumiu a entrada pública. Depois disso as 3 redes passaram a abrir o site. Voltar ao Tunnel foi testado e o bloqueio voltou, por isso ficou o Caddy.

**Trocar a entrada (Caddy ↔ Tunnel).** Os nomes `client`, `distributor` e `rpc` precisam de um único registro cada:
- Caddy: registro `A` Somente DNS.
- Tunnel: registro "Túnel", criado pela rota em Rede › Túneis.

Um registro `A` que sobra impede a rota de criar o dela. Ao ativar o Caddy, troque o DNS **antes** de subir o serviço: o Let's Encrypt só emite o certificado quando o nome já aponta para a VPS, e tentativas antes disso contam no limite de falhas por hora.

**"Servidor não encontrado" depois da troca.** Se o registro foi apagado e recriado, o resolvedor que consultou o nome nesse intervalo guarda a resposta "não existe" por até 30 min. O DNS público pode estar certo e só aquele aparelho falhar. Para conferir, rode `resolvectl query <nome>` e compare com `curl 'https://dns.google/resolve?name=<nome>&type=A'`. Para limpar: `sudo resolvectl flush-caches` (Linux) e reiniciar o navegador; no celular, modo avião.

## 10. Teste MANUAL do Tunnel (não executado localmente)
1. Com `COMPOSE_PROFILES=tunnel`: `docker compose ps` → `cloudflared` healthy; `docker compose logs cloudflared` sem erros de autenticação.
2. `curl -s -XPOST https://rpc.gustavodrews.dev -H 'content-type: application/json' -H 'origin: https://client.gustavodrews.dev' -d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}'` → `0x7a69`.
3. O mesmo com `anvil_setBalance` ou `evm_mine` → erro `-32601`.
4. Abrir Client/Distributor, conectar MetaMask e pagar uma cobrança.
5. `openssl s_client -connect oracle.gustavodrews.dev:3001 -servername oracle.gustavodrews.dev`.

# CI/CD (GitHub Actions)

```text
push main ─> Deploy VPS workflow ─> CI (ci.yml via workflow_call) ─> deploy (environment production)
PR → main ─> ci.yml apenas (sem deploy)
```
- `.github/workflows/ci.yml` (PR, manual e chamado pelo deploy; `contents: read`, sem secrets de produção): `contracts` (forge fmt/build/test e `docker/scripts/testar-vps-decidir.sh` contra Anvil efêmero), `rpc-gateway` (`npm test`), `frontends` (client/distributor: `npm ci`, testes, build com RPC `https://rpc.gustavodrews.dev`), `frontend-integration` (client/distributor contra Anvil efêmero com implantação + dados iniciais, relatório JUnit), `firmware` (`pio test -e native` e `pio run -e esp32dev`), `services` (oracle typecheck/test e integração com Anvil efêmero), `docker` (`compose config` local, VPS e VPS com profile `tunnel`, com placeholders fictícios + build das imagens, sem subir a stack) e `security` (arquivos sensíveis, `.env`/`.docker/vps.env` ignorados, padrões de chaves/segredos).
- `.github/workflows/deploy-vps.yml`: `push` em `main` e `workflow_dispatch` (GitHub → Actions → Deploy VPS → Run workflow; só executa a partir de `main`). Job `deploy` `needs: ci`, `environment: production` (URL do Client), `concurrency: production` com `cancel-in-progress: false`. Não há deploy por PR, tag, release ou outra branch. Runner GitHub-hosted + SSH (sem self-hosted runner).

## Configuração no GitHub (Settings → Environments → `production`)
Secrets do environment: `VPS_HOST`, `VPS_USER`, `VPS_SSH_PRIVATE_KEY`, `VPS_KNOWN_HOSTS`. `ANVIL_MNEMONICO`, `ORACLE_CHAVE_PRIVADA` e `CLOUDFLARE_TOKEN_TUNEL` **não** vão para o GitHub: ficam só no `.env` da VPS. Opcional: regras de proteção (reviewers) no environment.

## SSH
1. Gere uma chave dedicada: `ssh-keygen -t ed25519 -f gha_vps_tcc -C github-actions-tcc -N ''`.
2. Adicione `gha_vps_tcc.pub` ao `~/.ssh/authorized_keys` do usuário de deploy na VPS; guarde a privada em `VPS_SSH_PRIVATE_KEY` e apague o arquivo local.
3. `VPS_KNOWN_HOSTS`: `ssh-keyscan -t ed25519 <host>` executado manualmente, **conferindo o fingerprint** (`ssh-keygen -lf`) com o da VPS. O workflow usa `StrictHostKeyChecking=yes` e nunca faz keyscan.

## O que o deploy faz
`docker/scripts/implantar-vps.sh <sha>` na VPS: `git fetch`, `checkout main`, `reset --hard <sha>`, `submodule sync/update`, `./docker/scripts/vps-subir.sh` (sem `--do-zero`), verificação dos 6 serviços (`anvil client distributor rpc-gateway oracle caddy`; o `cloudflared` só existe com o profile `tunnel`), recarga do Caddyfile, logs em caso de falha e `Commit implantado: <SHA>` / `Versão: <git describe>`. Não usa `git clean`, `down -v`, `volume rm` nem toca no `.env`. Em seguida o runner executa smoke tests externos: `eth_chainId` = `0x7a69`, `eth_blockNumber`, `eth_accounts`/`anvil_mine` bloqueados (código JSON-RPC `-32601`), Client e Distributor com HTTP 200.

## Estado do Anvil
O volume `tcc_anvil-state` é preservado; `vps-subir.sh` pula Implantacao + DadosIniciais se o RegistroEnergia salvo continuar válido (ver seção 3). Persistência formal continua sendo teste manual.

## Verificar e depurar
Aba Actions → run → logs de cada step; ambientes em Deployments. Na VPS: `docker compose -f compose.yaml -f compose.vps.yaml ps` e `logs --tail 100 <serviço>`.

## Evolução futura
Rollback: `implantar-vps.sh` já aceita tag/SHA (`./docker/scripts/implantar-vps.sh v0.14.1`); falta expor isso como input do workflow manual. Não há rollback automático.
