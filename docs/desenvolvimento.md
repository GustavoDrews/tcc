# Desenvolvimento: ambiente local, variáveis e solução de problemas

Como rodar o portal autenticado (API + PostgreSQL + dApp da distribuidora) localmente. Para o restante do monorepo (Oracle, firmware, contratos), veja o `README.md` e o `CONTRIBUTING.md`.

## 1. Pré-requisitos

Docker (Compose v2.24+), Node 24, Foundry `v1.8.5` e [`uv`](https://docs.astral.sh/uv/) (a API fixa o CPython 3.13 em `services/api/.python-version`; o `uv` o instala se faltar).

## 2. Pilha completa pelo Docker (caminho recomendado)

```sh
cp .env.example .env            # preencha ORACLE_CHAVE_PRIVADA (conta #0 do Anvil, só local)
./docker/scripts/subir.sh
```

O `subir.sh` (estado limpo): Anvil + PostgreSQL → certificados → implantação + dados iniciais (autoriza o **relayer de desenvolvimento** como operador) → **migração do banco como job explícito** → build → serviços. Ele gera, em `.docker/` (ignorado pelo git), as senhas do banco (`.docker/api.env`) e a chave do relayer de desenvolvimento (`.docker/api/relayer.key`, a conta #4 do Anvil padrão: pública, sem valor real). O volume do PostgreSQL **persiste** entre execuções; o Anvil recomeça do zero (por isso o contrato novo e as operações antigas viram `failed (chain_reiniciada)` ao serem consultadas).

Primeiro acesso: crie o administrador (a senha é pedida no terminal):

```sh
COMPOSE_FILE=compose.yaml:compose.api.yaml docker compose run --rm api python -m tcc_api.cli criar-administrador --usuario <usuario>
```

Portal: <http://127.0.0.1:5174> (Client em `:5173`). O nginx do Distributor repassa `/api/` para a API; a API não tem porta publicada. Se apagar `.docker/api.env`, apague também o volume (`docker volume rm tcc_postgres-data`), porque os papéis do banco guardam as senhas antigas.

> `./docker/scripts/subir.sh` publica o Anvil em `127.0.0.1:8545`: se você roda um `anvil` nativo nessa porta, pare-o antes (ou use o ambiente do §3).

## 3. API fora do Docker (desenvolvimento rápido)

```sh
# 1) PostgreSQL e roles (o script de papéis é o mesmo do compose)
docker run -d --name tcc-api-pg -p 127.0.0.1:5432:5432 -e POSTGRES_DB=tcc_api \
  -e POSTGRES_PASSWORD="$PG_ADMIN" -e API_SENHA_MIGRADOR="$PG_MIG" -e API_SENHA_APP="$PG_APP" \
  -v "$PWD/docker/postgres/init-roles.sh:/docker-entrypoint-initdb.d/10-roles.sh:ro" postgres:18

# 2) Anvil + contrato (relayer = conta #4 do Anvil padrão)
anvil &                                     # 127.0.0.1:8545
cd contracts && ENDERECO_RELAYER=0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65 \
  URL_RPC=http://127.0.0.1:8545 ARQUIVO_SAIDA=/tmp/registro.env sh ../docker/scripts/implantar-contrato.sh

# 3) migração e primeiro administrador
cd ../services/api && uv sync --frozen
API_URL_BANCO_MIGRADOR="postgresql+psycopg://tcc_migrador:$PG_MIG@127.0.0.1:5432/tcc_api" API_PAPEL_APP=tcc_app uv run alembic upgrade head
export API_AMBIENTE=desenvolvimento API_COOKIE_SEGURO=false API_DOCS_HABILITADA=true \
  API_URL_BANCO="postgresql+psycopg://tcc_app:$PG_APP@127.0.0.1:5432/tcc_api" \
  API_URL_RPC=http://127.0.0.1:8545 API_ENDERECO_REGISTRO_ENERGIA=<endereço implantado> \
  API_ORIGENS_PERMITIDAS=http://127.0.0.1:5173 API_CHAVE_PRIVADA_RELAYER_ARQUIVO=<arquivo com a chave da conta #4>
uv run python -m tcc_api.cli criar-administrador --usuario admin
uv run uvicorn tcc_api.main:criar_app --factory --port 8000

# 4) dApp (o Vite repassa /api para http://127.0.0.1:8000)
cd ../../apps/distributor && cp .env.example .env   # preencha VITE_ENDERECO_REGISTRO_ENERGIA
npm ci && npm run dev                                # http://127.0.0.1:5173
```

Aqui a API fala **direto** com o Anvil (que tem contas desbloqueadas): é só desenvolvimento. No compose e na VPS ela passa pelo RPC Gateway.

## 4. Variáveis de ambiente

### API (`services/api`, prefixo `API_`; modelo em `services/api/.env.example`)

| Variável | Uso | Obrigatória | Sensível |
|---|---|---|---|
| `API_URL_BANCO` | Papel de **aplicação** do banco (`postgresql+psycopg://…`) | sim | **sim** (senha) |
| `API_URL_RPC` | JSON-RPC (na VPS: o RPC Gateway) | sim | não |
| `API_ENDERECO_REGISTRO_ENERGIA` | Endereço do contrato (EIP-55) | sim | não |
| `API_CHAVE_PRIVADA_RELAYER_ARQUIVO` | Arquivo (0400) com a chave do relayer | sim, fora do teste | **sim** |
| `API_CHAVE_PRIVADA_RELAYER` | Chave direta, só em desenvolvimento (recusada em produção) | não | **sim** |
| `API_AMBIENTE` | `production` (padrão, restritivo), `development` ou `test` | não | não |
| `API_ORIGENS_PERMITIDAS` | Origens exatas do portal (CSV; `https` em produção) | produção | não |
| `API_COOKIE_SEGURO` | `false` só em dev sem HTTPS (recusado em produção) | não | não |
| `API_SALTOS_PROXY_CONFIAVEIS` | Entradas de `X-Forwarded-For` que são proxies nossos | não | não |
| `API_CHAIN_ID` | Padrão 31337 | não | não |
| `API_SESSAO_INATIVIDADE_MINUTOS` / `API_SESSAO_MAXIMA_HORAS` | 30 min / 8 h | não | não |
| `API_LOGIN_MAX_FALHAS_PAR`, `API_LOGIN_MAX_FALHAS_IP`, `API_LOGIN_JANELA_MINUTOS` | 5 / 30 / 15 | não | não |
| `API_RECIBO_PRAZO_SEGUNDOS`, `API_RECIBO_INTERVALO_SEGUNDOS` | 20 s / 1 s | não | não |
| `API_REENVIAR_APOS_SEGUNDOS`, `API_DESCARTAR_OPERACAO_APOS_SEGUNDOS` | 30 s / 600 s | não | não |
| `API_ARGON2_CUSTO_TEMPO`, `API_ARGON2_MEMORIA_KIB`, `API_ARGON2_PARALELISMO` | 3 / 65536 / 4 | não | não |
| `API_DOCS_HABILITADA`, `API_NIVEL_LOG`, `API_CAMINHO_ABI` | Swagger (recusado em produção), nível de log, ABI | não | não |
| `API_URL_BANCO_MIGRADOR` | Papel **dono do esquema**, só no job de migração | migração | **sim** |
| `API_PAPEL_APP` | Papel da aplicação que a migração concede (padrão `tcc_app`) | não | não |

### Compose local e dApp

| Variável | Uso | Sensível |
|---|---|---|
| `POSTGRES_PASSWORD`, `API_SENHA_MIGRADOR`, `API_SENHA_APP` | Senhas do cluster e dos dois papéis (geradas pelo `subir.sh`) | **sim** |
| `ENDERECO_RELAYER` | Endereço que o DadosIniciais autoriza como operador (opcional; vazio = nada muda) | não |
| `API_ORIGENS_PERMITIDAS` (compose) | Padrão `http://127.0.0.1:5174,http://localhost:5174` | não |
| `VITE_URL_BASE_API` | Base da API no navegador (padrão `/api`) | não |
| `API_DESTINO_PROXY` | Destino do proxy `/api` do Vite em desenvolvimento (padrão `http://127.0.0.1:8000`) | não |
| `TESTE_URL_BANCO`, `TESTE_URL_RPC_ANVIL` | Só testes; veja `docs/testes.md` | URL do banco: sim |

## 5. Solução de problemas

| Sintoma | Causa e saída |
|---|---|
| A API cai ao subir com `ValidationError` | Falta variável obrigatória ou há combinação recusada (produção com `API_COOKIE_SEGURO=false`, chave direta, `API_ORIGENS_PERMITIDAS` vazio ou `http://`). A mensagem diz qual |
| `readyz` → `migracoes: desatualizada` | Rode o job de migração (`docker compose --profile init run --rm migrate`). A API nunca migra sozinha |
| `readyz` → `relayer: nao_autorizado` | O owner ainda não autorizou o endereço da conta operacional. Local: o `subir.sh` já faz no DadosIniciais; confira `ENDERECO_RELAYER`. Fora do local: tela **Carteiras** |
| `readyz` → `relayer: is_owner` | A chave do relayer é a do owner. A API recusa; gere outra chave |
| `readyz` → `contract: invalid` | Sem contrato no endereço, rede errada ou contrato antigo sem `operadoresAutorizados` (anterior ao papel de operador): reimplante (`docs/implantacao-e-migracao.md`) |
| Login `403 origem_nao_permitida`/`origem_obrigatoria` | A origem do navegador não está em `API_ORIGENS_PERMITIDAS` (exata, com a porta), ou a chamada não veio pelo mesmo host do portal |
| Login funciona mas a sessão "some" | Cookie `Secure` em HTTP: use `API_COOKIE_SEGURO=false` (só dev) ou HTTPS |
| `403 troca_senha_obrigatoria` | Senha provisória pendente: o portal pede a troca; pela API só `/autenticacao/*` funciona |
| Operação `desconhecida` | O receipt não chegou a tempo. Consulte `GET /operacoes/{id}` (reconcilia) ou a tela **Operações** → "Conferir na rede". Não repita sem conferir |
| `503 relayer_sem_saldo` | A conta operacional ficou sem gás. Local: o Anvil dá saldo; fora, financie o endereço |
| `subir.sh` falha por porta 8545 em uso | Há um `anvil` nativo; pare-o ou use o §3 |
| Testes de integração falham com "TESTE_URL_BANCO não definida" | É de propósito (nunca "pulam"): exporte as variáveis do `docs/testes.md` §3 |
| Mudei `API_SENHA_APP`/apaguei `.docker/api.env` e o banco recusa | Os papéis guardam a senha antiga: apague o volume `tcc_postgres-data` (perde os dados locais) |
