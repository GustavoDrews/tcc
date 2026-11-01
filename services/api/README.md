# tcc-api — API do portal da distribuidora

API REST (Python 3.13, FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 18) que autentica os funcionários, aplica os perfis (Administrador, Gerente, Funcionário), executa as operações on-chain do dia a dia como **operador** do `RegistroEnergia` (relayer) e registra quem pediu o quê. **Não tem a chave do owner.** O dApp do Cliente e o Oracle não dependem dela.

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
  main.py            # criar_app: rotas, middlewares, estado (relayer, cadeia, limitador)
  config.py          # Configuracao (prefixo API_), regras fail-fast por perfil
  cli.py             # criar-administrador, imprimir-matriz-rbac, imprimir-openapi
  modelos.py         # tabelas (SQLAlchemy); esquemas.py: corpos e respostas (Pydantic)
  security/          # senhas (Argon2id), sessoes, rbac (matriz), limite_tentativas, requisicao (IP/Origin)
  chain/             # abi, cliente (provedor guardado), relayer, chaves, evidencia (governança), codificacao
  services/          # autenticacao, usuarios, operacoes (relayer), carteiras, governanca
  routers/           # autenticacao, usuarios, auditoria, medidores, cobrancas, carteiras, governanca, operacoes, blockchain, saude
migrations/          # Alembic (revisão ptbr0001: 6 tabelas, auditoria append-only, grants)
tests/{unit,integration}/
```

## Comandos

```sh
uv sync --frozen                                   # dependências do uv.lock
uv run ruff check . && uv run ruff format --check . && uv run mypy src
uv run pytest tests/unit -q                        # sem banco nem cadeia
# integração: TESTE_URL_BANCO (banco *_test, local) e TESTE_URL_RPC_ANVIL (nunca 8545) — docs/testes.md §3
uv run python -m tcc_api.cli criar-administrador --usuario <usuario>   # primeiro administrador (interativo)
uv run python -m tcc_api.cli imprimir-matriz-rbac                       # matriz de permissões
uv run python -m tcc_api.cli imprimir-openapi > ../../docs/api/openapi.json
API_URL_BANCO_MIGRADOR=… uv run alembic upgrade head              # migração (job explícito)
```

Imagem: `docker build -f services/api/Dockerfile -t tcc-api:local .` (contexto na raiz do repositório). A API só sobe com todas as variáveis obrigatórias e combinações seguras (`.env.example`): o padrão é o perfil de **produção**, restritivo.
