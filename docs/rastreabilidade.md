# Rastreabilidade: requisito → código → teste → documento

Critérios de aceite da entrega "autenticação, perfis, API e relayer". Caminhos relativos à raiz; testes da API em `services/api/tests/`, do dApp em `apps/distributor/src/`.

| ID | Critério | Código | Teste | Documento |
|---|---|---|---|---|
| AUTH-001 | Login por usuário e senha, sem carteira | `routers/autenticacao.py`, `services/autenticacao.py`; `auth/sessao.tsx`, `pages/Login.tsx` | `integration/test_autenticacao_entrar.py`; `App.test.tsx` ("sem sessão mostra só o login…"); `pages/Login.test.tsx` | `autenticacao-rbac.md` §2–4 |
| AUTH-002 | Senha só em Argon2id | `security/senhas.py` | `unit/test_senhas.py`; `integration/test_autenticacao_entrar.py` | `autenticacao-rbac.md` §3 |
| AUTH-003 | Sessão expira (ociosa e absoluta), é revogável; desativar derruba a sessão | `security/sessoes.py`, `dependencias.py` | `integration/test_autenticacao_sessao.py`; `unit/test_tokens_sessao.py` | `autenticacao-rbac.md` §4 |
| AUTH-004 | Limite de tentativas e anti-enumeração | `security/limite_tentativas.py`, `services/autenticacao.py` | `integration/test_autenticacao_entrar.py` | `autenticacao-rbac.md` §4 |
| AUTH-005 | Bootstrap seguro (sem 2º administrador, senha fora de argumento) | `cli.py` | `integration/test_cli_criar_administrador.py` | `autenticacao-rbac.md` §2 |
| RBAC-001 | Matriz aplicada no backend | `security/rbac.py`, `dependencias.py` | `integration/test_matriz_rbac.py`; `unit/test_seguranca_rotas.py`; `unit/test_rbac.py`; `unit/test_docs_sincronia.py` | `autenticacao-rbac.md` §5 |
| RBAC-002 | Sem escalada de privilégio | `services/usuarios.py`, `esquemas.py` | `integration/test_administracao_usuarios.py` | `autenticacao-rbac.md` §5 |
| WAL-001 | Autorização de carteira é on-chain; cadastro não autoriza | `RegistroEnergia.sol`, `services/carteiras.py`, `chain/evidencia.py` | `contracts/test/PapelOperador.t.sol`; `integration/test_carteiras_governanca.py`; `pages/Carteiras.test.tsx` | `carteiras-e-relayer.md` §2, §4 |
| WAL-002 | Chave do owner nunca na API | `chain/cliente.py` (provedor guardado), `chain/chaves.py`, `main.py` | `unit/test_protecao_chain.py`; `integration/test_prontidao.py` (recusa relayer = owner) | `carteiras-e-relayer.md` §3, §7 |
| OP-001 | Operações via API equivalem às do owner | `services/operacoes.py`, `routers/medidores.py`, `routers/cobrancas.py` | `integration/test_operacoes_relayer.py` | `api.md` §3 |
| OP-002 | Funcionário → pedido → transação | `modelos.py` (`OperacaoChain`), `routers/operacoes.py` | `integration/test_operacoes_relayer.py`; `pages/Operacoes.test.tsx` | `banco-de-dados.md` §3 |
| OP-003 | Idempotência e resultado desconhecido | `services/operacoes.py` | `integration/test_operacoes_relayer.py`; `operations/relay.test.ts` | `api.md` §3 |
| CTR-001 | Owner × operador, função a função | `RegistroEnergia.sol` | `contracts/test/PapelOperador.t.sol` (20, incluindo 3 fuzz) | `carteiras-e-relayer.md` §2 |
| CTR-002 | `pagarCobranca` continua pagando o owner | `RegistroEnergia.sol` | `PapelOperador.t.sol::test_OperadorCobraECancelaEPagamentosVaoParaOOwner` | `contrato-inteligente.md` §2 |
| REG-001 | Cadastro de medidor e associação de cliente preservados | `operations/relay.ts` (só muda o executor) | Testes do wizard e do lote em `components/componentes.test.tsx` e as integrações do Anvil, **sem alteração** | `carteiras-e-relayer.md` §5 |
| REG-002 | Cliente e Oracle intactos | — | `git diff --stat -- apps/client services/oracle/src firmware` vazio; suítes do Cliente e do Oracle idênticas | `testes.md` §4 |
| TEST-001 | Nada removido para esconder falha | — | Tabela de adaptações | `testes.md` §7 |
| SEC-001 | Sem segredos versionados | `.gitignore`, `subir.sh`, `ci.yml` (job `security`) | Job `security` (regex estendida) | `seguranca-portal.md` §3 |
| DOC-001 | Documentação existe e reflete o código | `docs/` | `unit/test_docs_sincronia.py` (OpenAPI e matriz RBAC) | este arquivo |
| PERM-UI | Telas escondem o que o perfil não pode fazer (a API decide) | `pages/Medidores.tsx`, `pages/Cobrancas.tsx`, `App.tsx` | `pages/permissoes.test.tsx`; `App.test.tsx` | `autenticacao-rbac.md` §6 |
