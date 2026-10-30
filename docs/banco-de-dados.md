# Banco de dados da API (PostgreSQL)

Estado **implementado** em `services/api/migrations/versions/0001_initial_schema.py` e `services/api/src/tcc_api/models.py`. PostgreSQL 18, acessado por SQLAlchemy 2 (`psycopg` 3) e migrado por Alembic.

## 1. O que o banco guarda (e o que não guarda)

O banco é **operacional**: quem entra, o que pediu, o que a API fez em nome de quem. **Medidores, clientes, leituras, cobranças e pagamentos não são espelhados**: a fonte de verdade é o contrato `EnergyRegistry`, e o portal lê tudo direto do RPC. Isso evita um segundo estado que poderia divergir da cadeia.

| Dado | Fonte de verdade |
|---|---|
| Usuários, senhas (hash), perfis, sessões | PostgreSQL |
| Quem pediu cada operação, parâmetros, transação, estado | PostgreSQL (`chain_operations`) |
| Trilha de auditoria | PostgreSQL (`audit_events`, append-only) |
| Rótulo de uma carteira de operador | PostgreSQL (`wallets`) |
| **Se a carteira é operador**, medidores, clientes, leituras, cobranças, tarifa | **Contrato** |
| Chave privada do relayer, chave do owner | **Nunca no banco** (arquivo de segredo / carteira externa) |

## 2. Modelo

```mermaid
erDiagram
    users ||--o{ sessions : "tem"
    users ||--o{ wallets : "cadastra"
    users ||--o{ chain_operations : "pede"
    users ||--o{ audit_events : "gera"
    users ||--o{ users : "cria / desativa"

    users {
        uuid id PK
        varchar username UK "minúsculo, 3-64"
        varchar display_name
        enum role "admin | manager | employee"
        text password_hash "Argon2id (PHC)"
        bool must_change_password
        bool is_active
        timestamptz last_login_at
    }
    sessions {
        uuid id PK
        uuid user_id FK
        bytea token_hash UK "SHA-256 do token do cookie"
        timestamptz idle_expires_at
        timestamptz absolute_expires_at
        timestamptz revoked_at
        varchar revoked_reason
    }
    wallets {
        uuid id PK
        varchar address UK "EIP-55, não zero"
        varchar label
        uuid created_by FK
    }
    chain_operations {
        uuid id PK
        enum kind "11 do relayer + 3 do owner"
        enum state "pending|submitted|confirmed|failed|unknown"
        uuid requested_by FK
        varchar idempotency_key "UK com requested_by"
        bytea request_hash
        jsonb params
        varchar chain_epoch
        varchar tx_hash
        bytea raw_transaction
    }
    audit_events {
        bigint id PK
        timestamptz occurred_at
        uuid actor_user_id FK
        varchar event_type
        enum outcome "success|denied|failure"
        jsonb details
    }
    rate_limit_hits {
        bigint id PK
        varchar bucket "hash de usuário+IP ou do IP"
        timestamptz hit_at
    }
```

## 3. Dicionário de dados

Os "enums" abaixo são `VARCHAR` com `CHECK` (sem tipo nativo do PostgreSQL): acrescentar um valor é uma migração simples.

### `users`
Sem `DELETE`: usuário é desativado, e as chaves estrangeiras são `RESTRICT` (o histórico nunca perde o autor).

| Coluna | Tipo | Observação |
|---|---|---|
| `id` | uuid PK | `gen_random_uuid()` |
| `username` | varchar(64) | único; `CHECK ^[a-z0-9][a-z0-9._-]{2,63}$` |
| `display_name` | varchar(120) | |
| `role` | texto com `CHECK` (`user_role`) | `admin`, `manager`, `employee` |
| `password_hash` | text | string PHC do Argon2id; nunca a senha |
| `must_change_password` | bool | `true` na criação e na redefinição |
| `is_active` / `deactivated_at` / `deactivated_by` | bool / timestamptz / uuid | `CHECK` mantém os três coerentes |
| `password_changed_at`, `last_login_at`, `created_at`, `created_by` | | |

### `sessions`
| Coluna | Observação |
|---|---|
| `token_hash` | `bytea`, único, `CHECK octet_length = 32`. Só o SHA-256 do token. O token CSRF é derivado por HMAC e **não** é gravado |
| `idle_expires_at`, `absolute_expires_at` | prazos ocioso (30 min) e absoluto (8 h) |
| `revoked_at`, `revoked_reason` | `logout`, `password_changed`, `role_changed`, `deactivated`, `password_reset`, `revoked_by_admin` |
| `ip`, `user_agent` | para o administrador reconhecer a sessão (truncados) |

Índice parcial das sessões ativas por usuário (`revoked_at IS NULL`).

### `wallets`
Só endereço, rótulo e autor. `CHECK` de formato e não zero; índice único em `lower(address)`. **Autorizar** um endereço não é gravar aqui: é uma transação do owner (`docs/carteiras-e-relayer.md`).

### `chain_operations`
Um pedido de um funcionário à cadeia (ou uma transação do owner registrada por um administrador).

| Coluna | Observação |
|---|---|
| `kind` | `register_meter`, `set_meter_customer`, `propose_meter_customer`, `apply_meter_customer_change`, `cancel_meter_customer_change`, `activate_meter`, `deactivate_meter`, `set_meter_firmware_version`, `clear_tamper`, `create_bill`, `cancel_bill` (relayer) e `set_tariff`, `authorize_operator`, `revoke_operator` (owner) |
| `state` | `pending → submitted → confirmed \| failed`; `unknown` quando o receipt não chegou a tempo |
| `requested_by` | `NOT NULL`: toda operação tem autor |
| `idempotency_key`, `request_hash` | única por `(requested_by, idempotency_key)`; mesma chave com corpo diferente = `409` |
| `params` | jsonb **sem segredos** (endereços, ids, motivos) |
| `chain_epoch` | identifica a cadeia (id, hash do bloco 0, contrato): recriar o Anvil com o banco intacto não confunde operações antigas com novas |
| `signer_address`, `nonce`, `raw_transaction`, `tx_hash`, `block_number` | a transação assinada é gravada **antes** do envio |
| `result` | jsonb (`meterId`, `billId`, ou `contractError` quando falhou) |
| `error_code`, `error_message` | falhas |

Restrições: `tx_hash` com formato; `state IN (submitted, confirmed, unknown)` exige `tx_hash`; **índice único parcial** em `tx_hash` onde `state <> 'failed'` (um retry idêntico reproduz os mesmos bytes e o mesmo hash, e a tentativa anterior falhada não bloqueia).

### `audit_events`
Trilha **append-only**: triggers `audit_events_no_update_delete` (linha) e `audit_events_no_truncate` (comando) recusam `UPDATE`, `DELETE` e `TRUNCATE` até para o dono da tabela, e o papel da aplicação nem recebe essas permissões. `details` só recebe chaves permitidas: nunca senha, token, cookie ou chave privada.

| Evento | Quando |
|---|---|
| `auth.login.success` / `.failure` / `.blocked` | login |
| `auth.logout`, `auth.password.changed`, `auth.password.change_failed` | sessão e senha |
| `authz.denied` | permissão negada (com permissão, método e caminho) |
| `user.created`, `.deactivated`, `.reactivated`, `.password_reset`, `.sessions_revoked`, `session.revoked` | administração |
| `wallet.registered`, `governance.confirmed` | carteiras e transações do owner |
| `operation.submitted` / `.confirmed` / `.failed` / `.unknown` | cada transição de uma operação |
| `bootstrap.admin_created` | primeiro administrador |

Falhas e negações são gravadas em transação própria, para o registro sobreviver ao erro da requisição.

### `rate_limit_hits`
Falhas de login recentes. `bucket` é um hash (usuário+IP, ou só IP). A aplicação tem `INSERT`, `SELECT` e `DELETE` (limpeza da janela).

## 4. Papéis do banco

| Papel | Quem usa | Permissões |
|---|---|---|
| `postgres` (superusuário) | Só a criação do cluster (script de inicialização) | Tudo; **não** é usado pela API |
| `tcc_migrator` | Job de migração (`API_MIGRATOR_DATABASE_URL`) | Dono do banco e do esquema; roda o Alembic |
| `tcc_app` | A API em execução (`API_DATABASE_URL`) | `SELECT/INSERT/UPDATE` em `users`, `sessions`, `wallets`, `chain_operations`; **só `SELECT/INSERT`** em `audit_events`; `SELECT/INSERT/DELETE` em `rate_limit_hits`; `SELECT` em `alembic_version` |

`/readyz` falha em produção se a API estiver conectada com um superusuário (`database_role: superuser`). A migração concede o menor privilégio a `API_APP_ROLE` (padrão `tcc_app`) e **falha se o papel não existir**: o script `docker/postgres/init-roles.sh` cria os dois papéis na criação do cluster.

## 5. Migração

A migração é um **job explícito**: a API nunca migra o banco ao subir (`/readyz` acusa `migrations: outdated` se a revisão do banco for diferente da esperada).

```sh
# local (Docker): feito por ./docker/scripts/up.sh
docker compose --profile init run --rm migrate
# fora do Docker
cd services/api
API_MIGRATOR_DATABASE_URL=<url do papel dono> API_APP_ROLE=tcc_app uv run alembic upgrade head
uv run alembic downgrade base     # desfaz (apaga as tabelas: só em desenvolvimento)
uv run alembic check              # o modelo e a migração estão iguais?
```

Sem `API_MIGRATOR_DATABASE_URL` o Alembic para (não há valor padrão, para nunca migrar um banco por engano). O modo offline não é suportado. Os testes de integração cobrem subida, descida, subida de novo e `alembic check` (`tests/integration/test_migrations.py`).

## 6. Backup e restauração

O projeto **não tem backup automático**. Os dados que importam são os de `users`, `sessions`, `chain_operations` e `audit_events`; o restante se refaz da cadeia. Procedimento manual de referência (ajuste host e papel):

```sh
pg_dump --format=custom --file=tcc_api.dump "postgresql://<superusuário>@<host>/tcc_api"
# restaurar em um banco novo, já com os papéis tcc_migrator e tcc_app criados:
pg_restore --no-owner --role=tcc_migrator --dbname="postgresql://<superusuário>@<host>/tcc_api_novo" tcc_api.dump
```

Depois de restaurar, rode `alembic upgrade head` (no-op se a revisão for a mesma) e confira `GET /readyz`. Teste a restauração antes de depender dela: nenhum restore foi exercitado neste repositório.

## 7. Dados de teste

Os testes **nunca** usam `API_DATABASE_URL`: exigem `TEST_DATABASE_URL`, sem valor padrão, com o nome do banco terminando em `_test` e host local. Cada teste ganha um banco novo clonado de um modelo já migrado e removido no fim (`docs/testes.md`).
