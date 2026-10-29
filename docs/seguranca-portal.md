# Segurança do portal da distribuidora (API, sessão e relayer)

Modelo de ameaças e controles do que esta entrega acrescentou: login e senha, perfis, API, PostgreSQL e relayer. Complementa `docs/seguranca.md` (dispositivo, Oracle e contrato). Cada controle cita o teste que o exercita (`services/api/tests`) ou diz que é só documental.

## 1. Ativos e fronteiras de confiança

| Ativo | Por que importa |
|---|---|
| Credenciais e sessões dos funcionários | Dão acesso às operações da distribuidora |
| Chave do relayer | Assina as operações do dia a dia |
| Chave do owner | Governança e recebimento dos pagamentos |
| Trilha de auditoria e `chain_operations` | Prova quem fez o quê |
| Estado do contrato | Fonte de verdade de medidores, clientes e cobranças |

```text
Navegador (funcionário) ──HTTPS, cookie HttpOnly──▶ nginx/Caddy ──▶ API ──▶ PostgreSQL
                                                                     └─▶ RPC Gateway ──▶ Anvil/EnergyRegistry
Navegador (administrador) ──carteira do owner──────────────────────────────────────────▶ RPC (só eth_sendRawTransaction)
```

Confiança: a API **não** confia no navegador (valida tudo, aplica o perfil), o banco **não** confia na API além do mínimo (papel sem superusuário, auditoria só de acréscimo), e o contrato **não** confia em ninguém (impõe as regras de estado). A API **não** tem a chave do owner.

## 2. Ameaças (STRIDE)

| Categoria | Ameaça | Controle | Evidência |
|---|---|---|---|
| **S**poofing | Adivinhar ou testar senhas | Argon2id; limite por par usuário+IP e por IP; 401/429 idênticos para usuário real e inexistente; hash fictício equaliza o tempo | `test_auth_login.py`, `test_passwords.py` |
| S | Roubo do token de sessão | Cookie `HttpOnly`, `Secure`, `SameSite=Strict`, `__Host-`; só o SHA-256 no banco; expiração ociosa e absoluta | `test_auth_session.py`, `test_sessions_tokens.py` |
| S | Ataque CSRF (inclusive do site irmão `client.`) | Token CSRF por HMAC + `Origin` exato obrigatório + `Sec-Fetch-Site` | `test_auth_session.py`, `test_request_helpers.py` |
| S | Forjar o IP para fugir do limite ou poluir a auditoria | IP lido da N-ésima entrada à direita de `X-Forwarded-For`; o nginx **substitui** o cabeçalho | `test_request_helpers.py`; verificação manual no compose (`docs/testes.md` §6) |
| **T**ampering | Alterar a trilha de auditoria | Triggers recusam `UPDATE`/`DELETE`/`TRUNCATE` até para o dono; o papel da aplicação nem tem essas permissões | `test_migrations.py` |
| T | Repetir ou alterar um pedido de escrita | `Idempotency-Key` + hash do pedido (corpo diferente = 409); transação assinada gravada antes do envio | `test_relayed_operations.py` |
| T | Passar um parâmetro fora do intervalo ao contrato | Validação na fronteira: `uint256`, EIP-55 estrito (a validação da `eth_utils` aceitava checksum errado), `deviceId` no padrão do Oracle, `bytes32` ≤ 32 bytes | `test_evm.py`, `test_operation_specs.py` |
| **R**epudiation | "Eu não fiz essa operação" | Cada operação grava autor, parâmetros, transação e transições; a trilha é só de acréscimo; `authz.denied` também é registrado | `test_relayed_operations.py`, `test_audit_read.py` |
| R | Administrador nega ter registrado a transação do owner | `governance.confirmed` registra o administrador que informou o hash (e a evidência fica na cadeia). **Não** prova quem controla a chave do owner | `test_wallets_governance.py` |
| **I**nformation disclosure | Senha, token ou chave em log, banco ou resposta | Redação de logs (inclui `Bearer`, cookies, chaves); `details` da auditoria só aceita chaves permitidas; erros sem *stack trace* nem eco de campo | `test_logging_config.py`, `test_audit_sanitize.py` |
| I | Enumerar usuários | Mesmas respostas e tempo para usuário inexistente/errado/desativado | `test_auth_login.py` |
| I | Vazamento do banco | Hash Argon2id; SHA-256 dos tokens; `params` sem segredos; nenhuma chave privada | `test_migrations.py` |
| I | Leituras on-chain são públicas | **Aceito**: o dado já está no RPC. O RBAC de leitura só organiza o portal (`docs/autenticacao-rbac.md` §6) | — |
| **D**enial of service | Excesso de tentativas de login | Limites por par e por IP (sem bloqueio permanente da conta) | `test_auth_login.py` |
| D | Inundar o nó pelo relayer ou pelo navegador | RPC Gateway com *allowlist*, limite por IP; a API recusa lotes JSON-RPC | `test_chain_guard.py`; `docker/rpc-gateway` |
| D | Relayer sem gás ou sem autorização | `readyz` acusa; a API responde 503 (`relayer_without_funds`, `relayer_not_authorized`) em vez de aceitar e perder o pedido | `test_relayed_operations.py`, `test_readiness.py` |
| **E**levation of privilege | Funcionário chamando rota de administrador | Negar por padrão; matriz por rota × 4 atores; `403` + `authz.denied` | `test_rbac_matrix.py`, `test_route_security.py` |
| E | Auto-promoção / `role` no corpo | Campos desconhecidos viram 422; ninguém altera o próprio perfil; último administrador protegido | `test_users_admin.py` |
| E | A API virar dona do contrato | O relayer é só operador; a API **recusa subir** se o relayer for o owner; `pause`/Oracles/tarifa/operadores são só do owner | `test_readiness.py` (recusa subir com relayer = owner), `test_operation_specs.py`, `OperatorRole.t.sol` |
| E | Operador criar operadores | `authorizeOperator`/`revokeOperator` são `onlyOwner` | `OperatorRole.t.sol` |
| E | Conta da aplicação do banco reescrevendo dados | Papel sem superusuário; `readyz` falha em produção se for superusuário | `test_migrations.py`, `test_readiness.py` |

## 3. Segredos

| Segredo | Onde fica | Quem lê | Observação |
|---|---|---|---|
| Senhas dos usuários | Só o hash, em `users.password_hash` | A API | Nunca em log, auditoria ou resposta; a provisória aparece **uma vez** |
| Token de sessão | Cookie `HttpOnly` do navegador; SHA-256 no banco | A API | Não passa por `localStorage` |
| Chave do relayer | Arquivo (0400) montado como segredo (`API_RELAYER_PRIVATE_KEY_FILE`) | O processo da API | Em produção a variável direta é recusada. Gás apenas |
| URLs do banco | Ambiente da API (`API_DATABASE_URL`) e do job de migração (`API_MIGRATOR_DATABASE_URL`) | API / migração | Papéis diferentes; nunca no repositório |
| Chave do owner | Carteira externa do titular | Navegador do titular | **Nunca** na API, no banco ou no frontend |
| Desenvolvimento local | `.docker/api.env` e `.docker/api/relayer.key` (gerados por `up.sh`, ignorados pelo git) | Compose local | A chave local é a conta #4 do Anvil padrão (pública, sem valor) |

O CI reprova arquivos sensíveis versionados, valores parecidos com segredos (`API_RELAYER_PRIVATE_KEY`, `POSTGRES_PASSWORD`, `API_APP_PASSWORD`, `API_MIGRATOR_PASSWORD` entram na verificação) e chave privada em texto.

## 4. Auditoria e logs

- **O que fica na auditoria:** logins (sucesso, falha, bloqueio), logout, troca de senha, negações de permissão, administração de usuários e sessões, carteiras, transações do owner registradas e cada transição das operações on-chain. Ver `docs/banco-de-dados.md` §3.
- **O que nunca entra:** senha (nem a provisória), token de sessão, cookie, token CSRF, chave privada e corpo de requisição. O nome de usuário de um login falho entra só como hash.
- **Logs HTTP:** método, caminho, status, duração e `request_id`. Nunca o corpo, cabeçalhos nem *query string*. Uma etapa de redação remove padrões de segredo antes de escrever.
- **Retenção:** não há política automática. A auditoria só cresce; arquivar ou particionar fica para quando houver volume.

## 5. Resposta a incidentes (roteiro)

| Situação | O que fazer |
|---|---|
| **Chave do relayer vazou** | O owner revoga o operador (`revokeOperator`, pelo portal ou direto na carteira) → a API passa a responder 503 `relayer_not_authorized` e o atacante perde o acesso. Gerar chave nova, autorizar o endereço novo, trocar o segredo (`docs/carteiras-e-relayer.md` §3). Conferir os eventos públicos do contrato (`clearTamper`, `cancelBill`, `registerMeter`...) desde o último momento confiável |
| **Senha de funcionário vazou** | Administrador: desativar (derruba as sessões na hora) ou redefinir a senha; revisar a auditoria do usuário |
| **Conta de administrador comprometida** | Outro administrador desativa a conta e revoga as sessões. Se for o único, a recuperação é pelo banco/CLI. Revisar usuários criados e carteiras cadastradas; conferir se algum operador não esperado foi autorizado (só o owner autoriza: o atacante não consegue sem a carteira do owner) |
| **Vazamento do banco** | Senhas protegidas por Argon2id e tokens por SHA-256; redefinir as senhas de todos por precaução e encerrar as sessões. Não há segredo de cadeia no banco |
| **Cadeia recriada** (Anvil novo) | Operações antigas viram `failed (chain_reset)` ao serem consultadas; o contrato novo precisa ser configurado (operador, Oracle) — `docs/implantacao-e-migracao.md` |
| **Chave do owner perdida** | Sem recuperação (owner `immutable`). A administração do contrato fica congelada; as operações já autorizadas continuam, mas não há como mudar a lista de operadores nem a tarifa |

## 6. Limitações e pendências

- Sem MFA, sem recuperação de senha por e-mail e sem notificação de login novo.
- A chave do relayer é uma chave quente: o controle é a revogação on-chain e a trilha pública, não a impossibilidade de abuso enquanto ela estiver válida.
- Instância única da API: o lock do relayer é do PostgreSQL (vale para vários *workers*), mas não há alta disponibilidade nem fila de reenvio entre instâncias.
- Rede controlada pelo operador (Anvil): o owner da infraestrutura também controla a cadeia. Mesma limitação do restante do protótipo.
- A **chave do owner já está na VPS** por desenho do protótipo (`docs/carteiras-e-relayer.md` §7); a API não a recebe.
- Nenhuma revisão de segurança independente foi feita sobre este código; os controles acima foram testados pelos testes do repositório, não auditados por terceiros.
