# tcc-api — API do portal da distribuidora

API REST (Python 3.13, FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 18) que autentica os funcionários, aplica os perfis (Administrador, Gerente, Funcionário), executa as operações on-chain do dia a dia como **operador** do `EnergyRegistry` (relayer) e registra quem pediu o quê. **Não tem a chave do owner.** O dApp do Cliente e o Oracle não dependem dela.

| Assunto | Documento |
|---|---|
| Login, sessão, CSRF, perfis e matriz de permissões | [`docs/autenticacao-rbac.md`](../../docs/autenticacao-rbac.md) |
| Endpoints, erros, idempotência e estados das operações | [`docs/api.md`](../../docs/api.md) e [`docs/api/openapi.json`](../../docs/api/openapi.json) |
| Tabelas, papéis do banco, migração e backup | [`docs/banco-de-dados.md`](../../docs/banco-de-dados.md) |
| Operador no contrato, relayer, governança do owner e custódia | [`docs/carteiras-e-relayer.md`](../../docs/carteiras-e-relayer.md) |
| Ameaças, segredos e resposta a incidentes | [`docs/seguranca-portal.md`](../../docs/seguranca-portal.md) |
| Ambiente local, variáveis e solução de problemas | [`docs/desenvolvimento.md`](../../docs/desenvolvimento.md) |
| Testes e resultados | [`docs/testes.md`](../../docs/testes.md) |

## Estrutura

```text
src/tcc_api/
  main.py            # create_app: rotas, middlewares, estado (relayer, cadeia, limitador)
  config.py          # Settings (prefixo API_), regras fail-fast por perfil
  cli.py             # bootstrap-admin, print-rbac-matrix, print-openapi
  security/          # passwords (Argon2id), sessions, rbac (matriz), throttle, request (IP/Origin)
  chain/             # abi, client (provedor guardado), relayer, keys, evidence (governança), encoding
  services/          # auth, users, operations (relayer), wallets, governance
  routers/           # auth, users, audit, meters, bills, wallets, governance, operations, chain, health
migrations/          # Alembic (revisão 0001: 6 tabelas, auditoria append-only, grants)
tests/{unit,integration}/
```

## Comandos

```sh
uv sync --frozen                                   # dependências do uv.lock
uv run ruff check . && uv run ruff format --check . && uv run mypy src
uv run pytest tests/unit -q                        # sem banco nem cadeia
# integração: TEST_DATABASE_URL (banco *_test, local) e TEST_ANVIL_RPC_URL (nunca 8545) — docs/testes.md §3
uv run python -m tcc_api.cli bootstrap-admin --username <usuario>   # primeiro administrador (interativo)
uv run python -m tcc_api.cli print-rbac-matrix                       # matriz de permissões
uv run python -m tcc_api.cli print-openapi > ../../docs/api/openapi.json
API_MIGRATOR_DATABASE_URL=… uv run alembic upgrade head              # migração (job explícito)
```

Imagem: `docker build -f services/api/Dockerfile -t tcc-api:local .` (contexto na raiz do repositório). A API só sobe com todas as variáveis obrigatórias e combinações seguras (`.env.example`): o padrão é o perfil de **produção**, restritivo.
