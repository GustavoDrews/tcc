# Rastreabilidade: requisito → código → teste → documento

Critérios de aceite da entrega "autenticação, perfis, API e relayer". Caminhos relativos à raiz; testes da API em `services/api/tests/`, do dApp em `apps/distributor/src/`.

| ID | Critério | Código | Teste | Documento |
|---|---|---|---|---|
| AUTH-001 | Login por usuário e senha, sem carteira | `routers/auth.py`, `services/auth.py`; `auth/session.tsx`, `pages/Login.tsx` | `integration/test_auth_login.py`; `App.test.tsx` ("sem sessão mostra só o login…"); `pages/Login.test.tsx` | `autenticacao-rbac.md` §2–4 |
| AUTH-002 | Senha só em Argon2id | `security/passwords.py` | `unit/test_passwords.py`; `integration/test_auth_login.py` | `autenticacao-rbac.md` §3 |
| AUTH-003 | Sessão expira (ociosa e absoluta), é revogável; desativar derruba a sessão | `security/sessions.py`, `deps.py` | `integration/test_auth_session.py`; `unit/test_sessions_tokens.py` | `autenticacao-rbac.md` §4 |
| AUTH-004 | Limite de tentativas e anti-enumeração | `security/throttle.py`, `services/auth.py` | `integration/test_auth_login.py` | `autenticacao-rbac.md` §4 |
| AUTH-005 | Bootstrap seguro (sem 2º administrador, senha fora de argumento) | `cli.py` | `integration/test_bootstrap_cli.py` | `autenticacao-rbac.md` §2 |
| RBAC-001 | Matriz aplicada no backend | `security/rbac.py`, `deps.py` | `integration/test_rbac_matrix.py`; `unit/test_route_security.py`; `unit/test_rbac.py`; `unit/test_docs_sync.py` | `autenticacao-rbac.md` §5 |
| RBAC-002 | Sem escalada de privilégio | `services/users.py`, `schemas.py` | `integration/test_users_admin.py` | `autenticacao-rbac.md` §5 |
| WAL-001 | Autorização de carteira é on-chain; cadastro não autoriza | `EnergyRegistry.sol`, `services/wallets.py`, `chain/evidence.py` | `contracts/test/OperatorRole.t.sol`; `integration/test_wallets_governance.py`; `pages/Wallets.test.tsx` | `carteiras-e-relayer.md` §2, §4 |
| WAL-002 | Chave do owner nunca na API | `chain/client.py` (provedor guardado), `chain/keys.py`, `main.py` | `unit/test_chain_guard.py`; `integration/test_readiness.py` (recusa relayer = owner) | `carteiras-e-relayer.md` §3, §7 |
| OP-001 | Operações via API equivalem às do owner | `services/operations.py`, `routers/meters.py`, `routers/bills.py` | `integration/test_relayed_operations.py` | `api.md` §3 |
| OP-002 | Funcionário → pedido → transação | `models.py` (`ChainOperation`), `routers/operations.py` | `integration/test_relayed_operations.py`; `pages/Operations.test.tsx` | `banco-de-dados.md` §3 |
| OP-003 | Idempotência e resultado desconhecido | `services/operations.py` | `integration/test_relayed_operations.py`; `operations/relay.test.ts` | `api.md` §3 |
| CTR-001 | Owner × operador, função a função | `EnergyRegistry.sol` | `contracts/test/OperatorRole.t.sol` (20, incluindo 3 fuzz) | `carteiras-e-relayer.md` §2 |
| CTR-002 | `payBill` continua pagando o owner | `EnergyRegistry.sol` | `OperatorRole.t.sol::test_OperatorBillsAndCancelsAndPaymentsStillGoToTheOwner` | `contrato-inteligente.md` §2 |
| REG-001 | Cadastro de medidor e associação de cliente preservados | `operations/relay.ts` (só muda o executor) | Testes do wizard e do lote em `components/components.test.tsx` e as integrações do Anvil, **sem alteração** | `carteiras-e-relayer.md` §5 |
| REG-002 | Cliente e Oracle intactos | — | `git diff --stat -- apps/client services/oracle/src firmware` vazio; suítes do Cliente e do Oracle idênticas | `testes.md` §4 |
| TEST-001 | Nada removido para esconder falha | — | Tabela de adaptações | `testes.md` §7 |
| SEC-001 | Sem segredos versionados | `.gitignore`, `up.sh`, `ci.yml` (job `security`) | Job `security` (regex estendida) | `seguranca-portal.md` §3 |
| DOC-001 | Documentação existe e reflete o código | `docs/` | `unit/test_docs_sync.py` (OpenAPI e matriz RBAC) | este arquivo |
| PERM-UI | Telas escondem o que o perfil não pode fazer (a API decide) | `pages/Meters.tsx`, `pages/Bills.tsx`, `App.tsx` | `pages/permissions.test.tsx`; `App.test.tsx` | `autenticacao-rbac.md` §6 |
