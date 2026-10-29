# Desenvolvimento: ambiente local, variáveis e solução de problemas

Como rodar o portal autenticado (API + PostgreSQL + dApp da distribuidora) localmente. Para o restante do monorepo (Oracle, firmware, contratos), veja o `README.md` e o `CONTRIBUTING.md`.

## 1. Pré-requisitos

Docker (Compose v2.24+), Node 24, Foundry `v1.8.5` e [`uv`](https://docs.astral.sh/uv/) (a API fixa o CPython 3.13 em `services/api/.python-version`; o `uv` o instala se faltar).

## 2. Pilha completa pelo Docker (caminho recomendado)

```sh
cp .env.example .env            # preencha ORACLE_PRIVATE_KEY (conta #0 do Anvil, só local)
./docker/scripts/up.sh
```

O `up.sh` (estado limpo): Anvil + PostgreSQL → certificados → Deploy + Seed (autoriza o **relayer de desenvolvimento** como operador) → **migração do banco como job explícito** → build → serviços. Ele gera, em `.docker/` (ignorado pelo git), as senhas do banco (`.docker/api.env`) e a chave do relayer de desenvolvimento (`.docker/api/relayer.key`, a conta #4 do Anvil padrão: pública, sem valor real). O volume do PostgreSQL **persiste** entre execuções; o Anvil recomeça do zero (por isso o contrato novo e as operações antigas viram `failed (chain_reset)` ao serem consultadas).

Primeiro acesso: crie o administrador (a senha é pedida no terminal):

```sh
COMPOSE_FILE=compose.yaml:compose.api.yaml docker compose run --rm api python -m tcc_api.cli bootstrap-admin --username <usuario>
```

Portal: <http://127.0.0.1:5174> (Client em `:5173`). O nginx do Distributor repassa `/api/` para a API; a API não tem porta publicada. Se apagar `.docker/api.env`, apague também o volume (`docker volume rm tcc_postgres-data`), porque os papéis do banco guardam as senhas antigas.

> `./docker/scripts/up.sh` publica o Anvil em `127.0.0.1:8545`: se você roda um `anvil` nativo nessa porta, pare-o antes (ou use o ambiente do §3).

## 3. API fora do Docker (desenvolvimento rápido)

```sh
# 1) PostgreSQL e roles (o script de papéis é o mesmo do compose)
docker run -d --name tcc-api-pg -p 127.0.0.1:5432:5432 -e POSTGRES_DB=tcc_api \
  -e POSTGRES_PASSWORD="$PG_ADMIN" -e API_MIGRATOR_PASSWORD="$PG_MIG" -e API_APP_PASSWORD="$PG_APP" \
  -v "$PWD/docker/postgres/init-roles.sh:/docker-entrypoint-initdb.d/10-roles.sh:ro" postgres:18

# 2) Anvil + contrato (relayer = conta #4 do Anvil padrão)
anvil &                                     # 127.0.0.1:8545
cd contracts && RELAYER_ADDRESS=0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65 \
  RPC_URL=http://127.0.0.1:8545 OUTPUT_FILE=/tmp/registry.env sh ../docker/scripts/deploy-seed.sh

# 3) migração e primeiro administrador
cd ../services/api && uv sync --frozen
API_MIGRATOR_DATABASE_URL="postgresql+psycopg://tcc_migrator:$PG_MIG@127.0.0.1:5432/tcc_api" API_APP_ROLE=tcc_app uv run alembic upgrade head
export API_ENVIRONMENT=development API_COOKIE_SECURE=false API_DOCS_ENABLED=true \
  API_DATABASE_URL="postgresql+psycopg://tcc_app:$PG_APP@127.0.0.1:5432/tcc_api" \
  API_RPC_URL=http://127.0.0.1:8545 API_ENERGY_REGISTRY_ADDRESS=<endereço do Seed> \
  API_ALLOWED_ORIGINS=http://127.0.0.1:5173 API_RELAYER_PRIVATE_KEY_FILE=<arquivo com a chave da conta #4>
uv run python -m tcc_api.cli bootstrap-admin --username admin
uv run uvicorn tcc_api.main:create_app --factory --port 8000

# 4) dApp (o Vite repassa /api para http://127.0.0.1:8000)
cd ../../apps/distributor && cp .env.example .env   # preencha VITE_ENERGY_REGISTRY_ADDRESS
npm ci && npm run dev                                # http://127.0.0.1:5173
```

Aqui a API fala **direto** com o Anvil (que tem contas desbloqueadas): é só desenvolvimento. No compose e na VPS ela passa pelo RPC Gateway.

## 4. Variáveis de ambiente

### API (`services/api`, prefixo `API_`; modelo em `services/api/.env.example`)

| Variável | Uso | Obrigatória | Sensível |
|---|---|---|---|
| `API_DATABASE_URL` | Papel de **aplicação** do banco (`postgresql+psycopg://…`) | sim | **sim** (senha) |
| `API_RPC_URL` | JSON-RPC (na VPS: o RPC Gateway) | sim | não |
| `API_ENERGY_REGISTRY_ADDRESS` | Endereço do contrato (EIP-55) | sim | não |
| `API_RELAYER_PRIVATE_KEY_FILE` | Arquivo (0400) com a chave do relayer | sim, fora do teste | **sim** |
| `API_RELAYER_PRIVATE_KEY` | Chave direta, só em desenvolvimento (recusada em produção) | não | **sim** |
| `API_ENVIRONMENT` | `production` (padrão, restritivo), `development` ou `test` | não | não |
| `API_ALLOWED_ORIGINS` | Origens exatas do portal (CSV; `https` em produção) | produção | não |
| `API_COOKIE_SECURE` | `false` só em dev sem HTTPS (recusado em produção) | não | não |
| `API_TRUSTED_PROXY_HOPS` | Entradas de `X-Forwarded-For` que são proxies nossos | não | não |
| `API_CHAIN_ID` | Padrão 31337 | não | não |
| `API_SESSION_IDLE_MINUTES` / `API_SESSION_ABSOLUTE_HOURS` | 30 min / 8 h | não | não |
| `API_LOGIN_PAIR_MAX_FAILURES`, `API_LOGIN_IP_MAX_FAILURES`, `API_LOGIN_WINDOW_MINUTES` | 5 / 30 / 15 | não | não |
| `API_RECEIPT_TIMEOUT_SECONDS`, `API_RECEIPT_POLL_SECONDS` | 20 s / 1 s | não | não |
| `API_REBROADCAST_AFTER_SECONDS`, `API_OPERATION_DROP_AFTER_SECONDS` | 30 s / 600 s | não | não |
| `API_ARGON2_TIME_COST`, `API_ARGON2_MEMORY_KIB`, `API_ARGON2_PARALLELISM` | 3 / 65536 / 4 | não | não |
| `API_DOCS_ENABLED`, `API_LOG_LEVEL`, `API_ABI_PATH` | Swagger (recusado em produção), nível de log, ABI | não | não |
| `API_MIGRATOR_DATABASE_URL` | Papel **dono do esquema**, só no job de migração | migração | **sim** |
| `API_APP_ROLE` | Papel da aplicação que a migração concede (padrão `tcc_app`) | não | não |

### Compose local e dApp

| Variável | Uso | Sensível |
|---|---|---|
| `POSTGRES_PASSWORD`, `API_MIGRATOR_PASSWORD`, `API_APP_PASSWORD` | Senhas do cluster e dos dois papéis (geradas pelo `up.sh`) | **sim** |
| `RELAYER_ADDRESS` | Endereço que o Seed autoriza como operador (opcional; vazio = nada muda) | não |
| `API_ALLOWED_ORIGINS` (compose) | Padrão `http://127.0.0.1:5174,http://localhost:5174` | não |
| `VITE_API_BASE_URL` | Base da API no navegador (padrão `/api`) | não |
| `API_PROXY_TARGET` | Destino do proxy `/api` do Vite em desenvolvimento (padrão `http://127.0.0.1:8000`) | não |
| `TEST_DATABASE_URL`, `TEST_ANVIL_RPC_URL` | Só testes; veja `docs/testes.md` | URL do banco: sim |

## 5. Solução de problemas

| Sintoma | Causa e saída |
|---|---|
| A API cai ao subir com `ValidationError` | Falta variável obrigatória ou há combinação recusada (produção com `API_COOKIE_SECURE=false`, chave direta, `API_ALLOWED_ORIGINS` vazio ou `http://`). A mensagem diz qual |
| `readyz` → `migrations: outdated` | Rode o job de migração (`docker compose --profile init run --rm migrate`). A API nunca migra sozinha |
| `readyz` → `relayer: not_authorized` | O owner ainda não autorizou o endereço da conta operacional. Local: o `up.sh` já faz no Seed; confira `RELAYER_ADDRESS`. Fora do local: tela **Carteiras** |
| `readyz` → `relayer: is_owner` | A chave do relayer é a do owner. A API recusa; gere outra chave |
| `readyz` → `contract: invalid` | Sem contrato no endereço, rede errada ou contrato antigo sem `authorizedOperators` (anterior ao papel de operador): reimplante (`docs/implantacao-e-migracao.md`) |
| Login `403 origin_not_allowed`/`origin_required` | A origem do navegador não está em `API_ALLOWED_ORIGINS` (exata, com a porta), ou a chamada não veio pelo mesmo host do portal |
| Login funciona mas a sessão "some" | Cookie `Secure` em HTTP: use `API_COOKIE_SECURE=false` (só dev) ou HTTPS |
| `403 password_change_required` | Senha provisória pendente: o portal pede a troca; pela API só `/auth/*` funciona |
| Operação `unknown` | O receipt não chegou a tempo. Consulte `GET /operations/{id}` (reconcilia) ou a tela **Operações** → "Conferir na rede". Não repita sem conferir |
| `503 relayer_without_funds` | A conta operacional ficou sem gás. Local: o Anvil dá saldo; fora, financie o endereço |
| `up.sh` falha por porta 8545 em uso | Há um `anvil` nativo; pare-o ou use o §3 |
| Testes de integração falham com "TEST_DATABASE_URL não definida" | É de propósito (nunca "pulam"): exporte as variáveis do `docs/testes.md` §3 |
| Mudei `API_APP_PASSWORD`/apaguei `.docker/api.env` e o banco recusa | Os papéis guardam a senha antiga: apague o volume `tcc_postgres-data` (perde os dados locais) |
