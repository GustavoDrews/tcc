# Manutenção: como estender o portal autenticado

Receitas para mudanças comuns em `services/api`, no contrato e em `apps/distributor`, com os artefatos que **precisam** ser regenerados (todos têm um teste que reprova a divergência).

## 1. Versões fixadas (mude em todos os lugares juntos)

| Item | Onde |
|---|---|
| Foundry `v1.8.5` | `compose.yaml`, `contracts/Dockerfile`, `ci.yml` (`env.FOUNDRY_VERSION`), `docker/scripts/up.sh` |
| Python 3.13 | `services/api/.python-version`, `pyproject.toml` (`requires-python`), `services/api/Dockerfile`, `ci.yml` (`setup-uv`) |
| `uv` 0.12.3 | `services/api/Dockerfile`, `ci.yml` |
| PostgreSQL 18 | `compose.api.yaml`, `ci.yml` (*service container*). O ponto de montagem dos dados é `/var/lib/postgresql` (PG 18) |
| Node 24 | Dockerfiles dos dApps, `ci.yml` |

Dependências Python: `uv lock --upgrade-package <nome>` e commit do `uv.lock`; o CI e a imagem usam `uv sync --frozen`.

## 2. Nova permissão ou nova rota

1. `services/api/src/tcc_api/security/rbac.py`: acrescente a `Permission` e distribua em `ROLE_PERMISSIONS` (lista explícita por papel; negar por padrão).
2. A rota usa `Depends(require_permission(...))` (ou `require_any_permission`/`CurrentAuth`). `tests/unit/test_route_security.py` reprova rota privada sem permissão declarada.
3. Regenere os artefatos:
   ```sh
   cd services/api
   uv run python -m tcc_api.cli print-rbac-matrix      # cole entre os marcadores de docs/autenticacao-rbac.md
   uv run python -m tcc_api.cli print-openapi > ../../docs/api/openapi.json
   uv run python - <<'PY' > ../../apps/distributor/src/test/rolePermissions.json
   import json
   from tcc_api.security.rbac import ROLE_PERMISSIONS
   print(json.dumps({r.value: sorted(p.value for p in ps) for r, ps in ROLE_PERMISSIONS.items()}, indent=2))
   PY
   ```
4. dApp: `apps/distributor/src/auth/permissions.ts` (nome da permissão), `pageAccess` em `App.tsx` se for uma tela nova, e `can(...)` nas telas. A interface só organiza; a API decide.
5. Testes: a matriz de rotas × atores (`test_rbac_matrix.py`) e os testes da tela.

## 3. Nova operação on-chain (relayer)

1. **Contrato**: a função usa `onlyOperator` (ou `onlyOwner`, se for governança) e tem testes positivos e negativos (`contracts/test`). Se for **só do owner**, acrescente o nome à lista de `tests/unit/test_operation_specs.py` (a API jamais deve chamá-la).
2. `npm run generate --prefix packages/abi` (ABI versionada). Confira que só acrescentou entradas; senão é mudança de interface (§4).
3. API: `OperationKind` em `models.py`, `OperationSpec` em `services/operations.py`, rota em `routers/` com `IdempotencyKey`, mapeamento dos erros do contrato em `CONTRACT_ERROR_STATUS` (409/422/404/503) e **uma migração** (o enum é `VARCHAR` com `CHECK`, e o `CHECK` precisa aceitar o valor novo; acompanhe `EXPECTED_REVISION` em `schema.py`).
4. dApp: `RegistryWrite` em `blockchain/registry.ts`, tradução em `operations/relay.ts` (`requestFor`; o teste "cobre todas as funções do registro" conta as relayed) e mensagem de erro em `blockchain/errors.ts`.
5. Regenere o OpenAPI e atualize `docs/api.md`.

## 4. Mudança na interface pública do contrato

Siga o checklist do `CONTRIBUTING.md` e acrescente: a API recusa um contrato antigo (`check_contract_version`), então decida se é preciso reimplantar a VPS (`docs/implantacao-e-migracao.md`: **um merge nunca reimplanta o contrato**). Cliente, Oracle e `packages/types` só mudam onde forem afetados; o dApp do Cliente não deve ser tocado sem pedido explícito.

## 5. Nova migração do banco

```sh
cd services/api
API_MIGRATOR_DATABASE_URL=<url do papel dono, de um banco descartável> API_APP_ROLE=tcc_app \
  uv run alembic revision --autogenerate -m "descrição curta"
```

Revise o arquivo gerado (índices parciais, `CHECK` e *grants* não vêm completos do autogerar), atualize `EXPECTED_REVISION` e rode `tests/integration/test_migrations.py` (sobe, desce, sobe de novo e confere `alembic check`). Mantenha o menor privilégio do papel da aplicação: conceda explicitamente o que a API precisa, e nada de `UPDATE`/`DELETE` em `audit_events`.

## 6. Usuários, papéis e carteiras em produção

- Primeiro administrador: `python -m tcc_api.cli bootstrap-admin`. Os demais, pela tela **Usuários**.
- Trocar o perfil de alguém encerra as sessões dele.
- Rotação do relayer: `docs/carteiras-e-relayer.md` §3.
- Trilha: tela **Auditoria** (Administrador). Nada na auditoria é apagado ou editado.

## 7. Débito conhecido

Registrado para o orientador/mantenedor decidirem; nada disto bloqueia o uso:

- Sem MFA nem recuperação de senha por e-mail.
- Sem teste de navegador real do portal completo e sem medição de cobertura do front-end.
- Sem backup automático do PostgreSQL e sem serviços da API na `compose.vps.yaml`.
- Owner ainda na VPS (`docs/carteiras-e-relayer.md` §7).
- Três testes antigos caem na porta 8545 quando a variável de RPC falta (`docs/testes.md` §2).
