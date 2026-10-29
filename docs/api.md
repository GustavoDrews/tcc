# API do portal da distribuidora (`services/api`)

API REST em Python (FastAPI) que autentica os funcionários, aplica os perfis e executa as operações on-chain do dia a dia por uma conta operacional. O contrato do OpenAPI está versionado em [`docs/api/openapi.json`](api/openapi.json) e **é conferido por teste** (`tests/unit/test_openapi_snapshot.py`); para regenerar:

```sh
cd services/api && uv run python -m tcc_api.cli print-openapi > ../../docs/api/openapi.json
```

Em desenvolvimento, `API_DOCS_ENABLED=true` liga `/docs` (Swagger). Em produção a API **recusa subir** com a documentação interativa ligada.

## 1. Convenções

| Item | Regra |
|---|---|
| Base | `/api/v1` (o portal usa a mesma origem; no compose local, o nginx do distributor repassa `/api/`). `/healthz` e `/readyz` ficam na raiz |
| Formato | JSON em `camelCase`. Corpos de requisição **rejeitam campos desconhecidos** (`422`) |
| Autenticação | Cookie de sessão `HttpOnly` (`__Host-session` em produção, `session` em dev). Sem sessão: `401 unauthenticated` |
| Escritas | `X-CSRF-Token` (de `/auth/login` ou `/auth/me`) e `Origin` exato (`API_ALLOWED_ORIGINS`). Faltando: `403 csrf_invalid`, `origin_required`, `origin_not_allowed` |
| Idempotência | Toda escrita que vira transação exige `Idempotency-Key` (8 a 80 caracteres: letras, dígitos, `-`, `_`), único **por usuário** |
| Tempo | Instantes em ISO 8601 UTC |
| Valores on-chain | Inteiros JSON dentro do limite seguro de JavaScript para ids e índices; a API valida `uint256` na fronteira |
| Requisição | `X-Request-Id` (opcional) é devolvido na resposta e entra nos logs e na auditoria |
| Cabeçalhos | `Cache-Control: no-store` em tudo sob `/api/`; `X-Content-Type-Options: nosniff`; `Referrer-Policy: no-referrer` |

### Erros

Formato único, sem *stack trace*, sem texto de exceção interna e sem eco do valor recebido:

```json
{ "error": { "code": "forbidden", "message": "Sem permissão para esta operação.", "requestId": "9f2c…", "details": { } } }
```

| HTTP | `code` (exemplos) | Quando |
|---|---|---|
| 401 | `unauthenticated`, `invalid_credentials` | Sem sessão / credencial inválida (mesma resposta para usuário inexistente, senha errada e usuário desativado) |
| 403 | `forbidden`, `password_change_required`, `csrf_invalid`, `origin_not_allowed` | Perfil sem a permissão; senha provisória pendente; CSRF/origem |
| 404 | `not_found`, `InvalidMeter`/`BillNotFound` (como `contractError`) | Recurso inexistente |
| 409 | `idempotency_conflict`, `contract_reverted` | Mesma chave com corpo diferente; regra de estado do contrato (`DeviceAlreadyRegistered`, `BillAlreadyExists`, `CustomerChangeRequiresNotice`...) |
| 422 | `validation_error`, `contract_reverted`, `idempotency_key_required` | Entrada inválida (API) ou recusada pelo contrato (`ZeroValue`, `InvalidBillPeriod`...) |
| 429 | `too_many_attempts` | Limite de tentativas de login |
| 503 | `chain_unavailable`, `relayer_not_authorized`, `relayer_without_funds`, `operation_pending` | Nó fora do ar; a conta operacional não está autorizada no contrato (`NotOperator`) ou o contrato está pausado; operação ainda não enviada |

Quando o contrato recusa, `details.contractError` traz o nome do erro (por exemplo `BillAlreadyExists`); o dApp o traduz com a mesma tabela usada nas simulações da carteira.

## 2. Endpoints

`—` = só exige sessão. `idem.` = exige `Idempotency-Key`. A coluna *Permissão* vem de `docs/autenticacao-rbac.md`.

### Sessão

| Método e caminho | Permissão | Efeito |
|---|---|---|
| `POST /auth/login` | pública (limitada) | Cria a sessão; devolve usuário, permissões, `csrfToken` e `mustChangePassword` |
| `POST /auth/logout` | sessão | Encerra a sessão (`204`) |
| `GET /auth/me` | sessão | Usuário, permissões e `csrfToken` atuais |
| `POST /auth/change-password` | sessão | Troca a própria senha; as **outras** sessões caem |

### Usuários e sessões (`users.manage`)

| Método e caminho | Efeito |
|---|---|
| `GET /users`, `POST /users` | Listar (filtros `isActive`, `role`); criar com senha provisória (mostrada **uma vez**) |
| `GET /users/{id}`, `PATCH /users/{id}` | Ver; editar `displayName` e/ou `role` (revoga as sessões se o perfil muda) |
| `POST /users/{id}/deactivate`, `/reactivate`, `/reset-password` | Desativar (derruba as sessões), reativar, gerar nova senha provisória |
| `GET /users/{id}/sessions`, `DELETE /users/{id}/sessions`, `DELETE /sessions/{id}` | Listar, revogar todas, revogar uma |

### Auditoria e estado da cadeia

| Método e caminho | Permissão | Efeito |
|---|---|---|
| `GET /audit-events` | `audit.read` | Mais recentes primeiro; filtros `eventType`, `actorUserId`, `outcome`, `since`, `until`; paginação por `beforeId` |
| `GET /operations`, `GET /operations/{id}` | `operations.read_all` ou `operations.read_own` | Histórico com autor e hash; o `GET` por id **confere a cadeia** se a operação está em aberto |
| `GET /chain/status` | sessão | Rede, contrato, owner, pausa, tarifa e a conta operacional (endereço, se está autorizada) |

### Carteiras e governança (`wallets.manage`, `governance.confirm`)

| Método e caminho | Efeito |
|---|---|
| `GET /wallets`, `POST /wallets` | Listar com o estado **lido do contrato**; cadastrar endereço (EIP-55, não zero) e rótulo. Cadastrar **não autoriza** |
| `POST /governance/transactions` | Body `{ "txHash": "0x…" }`. Confere na cadeia que é uma chamada do **owner** ao contrato (`setTariff`, `authorizeOperator` ou `revokeOperator`) e registra. Repetir o mesmo hash devolve `200` sem duplicar |

### Operações pelo relayer (todas `idem.`)

| Método e caminho | Permissão | Função do contrato |
|---|---|---|
| `POST /meters` | `meters.register` | `registerMeter` (`deviceId`, `deviceIdentity` em texto; `firmwareVersion` inteiro). `result.meterId` quando confirmada |
| `PUT /meters/{id}/customer` | `customer.assign` | `setMeterCustomer` (primeiro cliente) |
| `POST /meters/{id}/customer-change` | `customer.change` | `proposeMeterCustomer` (aviso de 7 dias) |
| `POST /meters/{id}/customer-change/apply` | `customer.change` | `applyMeterCustomerChange` |
| `DELETE /meters/{id}/customer-change` | `customer.change` | `cancelMeterCustomerChange` |
| `POST /meters/{id}/activate`, `/deactivate` | `meters.set_active` | `activateMeter` / `deactivateMeter` |
| `PUT /meters/{id}/firmware-version` | `meters.set_firmware_version` | `setMeterFirmwareVersion` (informativa) |
| `POST /meters/{id}/tamper/clear` | `tamper.clear` | `clearTamper` (`reason` obrigatório) |
| `POST /bills` | `bills.create` | `createBill` (`meterId`, `startReadingIndex`, `endReadingIndex`, `dueDate`). `result.billId` |
| `POST /bills/{id}/cancel` | `bills.cancel` | `cancelBill` (`reason` obrigatório) |

`pause`, `unpause`, `authorizeOracle`, `revokeOracle`, `setDeviceIdentity`, `setTariff`, `authorizeOperator` e `revokeOperator` **não têm rota de relayer**: são do owner (`docs/carteiras-e-relayer.md`).

### Saúde

| Caminho | Resposta |
|---|---|
| `GET /healthz` | `200 {"status":"ok"}` (processo vivo) |
| `GET /readyz` | `200` só se tudo estiver `ok`; senão `503` com o detalhe por verificação (sem host, porta nem exceção) |

`readyz` confere: `database`, `migrations` (revisão esperada), `database_role` (não é superusuário, em produção), `rpc`, `contract` (o contrato expõe `authorizedOperators`: um contrato antigo é recusado) e `relayer` (`ok`, `not_authorized`, `is_owner` ou `not_configured`).

## 3. Operações on-chain: como uma escrita acontece

```text
POST /meters  (cookie + X-CSRF-Token + Origin + Idempotency-Key)
  1. sessão e permissão → 401/403
  2. chave de idempotência já usada? mesma operação → devolve a existente (200); corpo diferente → 409
  3. grava a operação como pending (autor, parâmetros)
  4. eth_call (simulação): o contrato recusa? → failed + contractError, 404/409/422, sem enviar nada
  5. [trava consultiva do PostgreSQL] nonce (pending) → assina localmente → grava nonce, hash e bytes → eth_sendRawTransaction
  6. espera o receipt (fora da trava):
       confirmado → 201 {state: confirmed, txHash, result}      revertido → failed
       sem receipt a tempo → 202 {state: unknown, txHash}       (nunca reenvia com outra assinatura)
```

Estados: `pending → submitted → confirmed | failed`; `unknown` quando o receipt não chegou. `GET /operations/{id}` reconcilia as operações em aberto **sem criar transação nova**: confere o receipt; se o nó não conhece a transação, reenvia **os mesmos bytes** depois de `API_REBROADCAST_AFTER_SECONDS` (30 s); depois de `API_OPERATION_DROP_AFTER_SECONDS` (10 min) sem aparecer, marca `failed (dropped)` e o usuário repete com uma nova chave. Se a cadeia foi recriada (`chain_epoch` diferente), a operação antiga vira `failed (chain_reset)`.

O dApp reaproveita a `Idempotency-Key` enquanto a falha for de rede ou de operação pendente, e a descarta quando a API dá uma resposta definitiva.

## 4. Exemplos (valores fictícios)

```sh
# login (a Origin precisa ser exatamente uma das permitidas)
curl -c jar -X POST https://distribuidora.exemplo.test/api/v1/auth/login \
  -H 'Origin: https://distribuidora.exemplo.test' -H 'Content-Type: application/json' \
  -d '{"username":"maria","password":"<senha>"}'
# → {"user":{"username":"maria","role":"employee",…},"permissions":["bills.create",…],"csrfToken":"…"}

# cadastrar medidor
curl -b jar -X POST https://distribuidora.exemplo.test/api/v1/meters \
  -H 'Origin: https://distribuidora.exemplo.test' -H 'X-CSRF-Token: <csrfToken>' \
  -H 'Idempotency-Key: cadastro-esp32-001' -H 'Content-Type: application/json' \
  -d '{"deviceId":"ESP32-001","deviceIdentity":"lumen-001","firmwareVersion":10400}'
# → 201 {"state":"confirmed","txHash":"0x…","result":{"meterId":4},"requestedByUsername":"maria",…}
# repetir o mesmo pedido, com a mesma chave → 200, mesma operação, nenhuma transação nova
```
