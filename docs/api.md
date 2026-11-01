# API do portal da distribuidora (`services/api`)

API REST em Python (FastAPI) que autentica os funcionários, aplica os perfis e executa as operações on-chain do dia a dia por uma conta operacional. O contrato do OpenAPI está versionado em [`docs/api/openapi.json`](api/openapi.json) e **é conferido por teste** (`tests/unit/test_docs_sincronia.py`); para regenerar:

```sh
cd services/api && uv run python -m tcc_api.cli imprimir-openapi > ../../docs/api/openapi.json
```

Em desenvolvimento, `API_DOCS_HABILITADA=true` liga `/docs` (Swagger). Em produção a API **recusa subir** com a documentação interativa ligada.

## 1. Convenções

| Item | Regra |
|---|---|
| Base | `/api/v1` (o portal usa a mesma origem; no compose local, o nginx do distributor repassa `/api/`). `/healthz` e `/readyz` ficam na raiz |
| Formato | JSON em `camelCase`. Corpos de requisição **rejeitam campos desconhecidos** (`422`) |
| Autenticação | Cookie de sessão `HttpOnly` (`__Host-sessao` em produção, `sessao` em dev). Sem sessão: `401 nao_autenticado` |
| Escritas | `X-CSRF-Token` (de `/autenticacao/entrar` ou `/autenticacao/eu`) e `Origin` exato (`API_ORIGENS_PERMITIDAS`). Faltando: `403 csrf_invalido`, `origem_obrigatoria`, `origem_nao_permitida` |
| Idempotência | Toda escrita que vira transação exige `Idempotency-Key` (8 a 80 caracteres: letras, dígitos, `-`, `_`), único **por usuário** |
| Tempo | Instantes em ISO 8601 UTC |
| Valores on-chain | Inteiros JSON dentro do limite seguro de JavaScript para ids e índices; a API valida `uint256` na fronteira |
| Requisição | `X-Request-Id` (opcional) é devolvido na resposta e entra nos logs e na auditoria |
| Cabeçalhos | `Cache-Control: no-store` em tudo sob `/api/`; `X-Content-Type-Options: nosniff`; `Referrer-Policy: no-referrer` |

### Erros

Formato único, sem *stack trace*, sem texto de exceção interna e sem eco do valor recebido:

```json
{ "erro": { "codigo": "proibido", "mensagem": "Sem permissão para esta operação.", "idRequisicao": "9f2c…", "detalhes": { } } }
```

| HTTP | `codigo` (exemplos) | Quando |
|---|---|---|
| 401 | `nao_autenticado`, `credenciais_invalidas` | Sem sessão / credencial inválida (mesma resposta para usuário inexistente, senha errada e usuário desativado) |
| 403 | `proibido`, `troca_senha_obrigatoria`, `csrf_invalido`, `origem_nao_permitida` | Perfil sem a permissão; senha provisória pendente; CSRF/origem |
| 404 | `nao_encontrado`, `MedidorInvalido`/`CobrancaInexistente` (como `erroContrato`) | Recurso inexistente |
| 409 | `conflito_idempotencia`, `contrato_reverteu` | Mesma chave com corpo diferente; regra de estado do contrato (`DispositivoJaRegistrado`, `CobrancaJaExiste`, `TrocaClienteExigeAviso`...) |
| 422 | `erro_validacao`, `contrato_reverteu`, `chave_idempotencia_obrigatoria` | Entrada inválida (API) ou recusada pelo contrato (`ValorZero`, `PeriodoCobrancaInvalido`...) |
| 429 | `tentativas_demais` | Limite de tentativas de login |
| 503 | `chain_indisponivel`, `relayer_nao_autorizado`, `relayer_sem_saldo`, `operacao_pendente` | Nó fora do ar; a conta operacional não está autorizada no contrato (`ApenasOperador`) ou o contrato está pausado; operação ainda não enviada |

Quando o contrato recusa, `detalhes.erroContrato` traz o nome do erro (por exemplo `CobrancaJaExiste`); o dApp o traduz com a mesma tabela usada nas simulações da carteira.

## 2. Endpoints

`—` = só exige sessão. `idem.` = exige `Idempotency-Key`. A coluna *Permissão* vem de `docs/autenticacao-rbac.md`.

### Sessão

| Método e caminho | Permissão | Efeito |
|---|---|---|
| `POST /autenticacao/entrar` | pública (limitada) | Cria a sessão; devolve usuário, permissões, `tokenCsrf` e `precisaTrocarSenha` |
| `POST /autenticacao/sair` | sessão | Encerra a sessão (`204`) |
| `GET /autenticacao/eu` | sessão | Usuário, permissões e `tokenCsrf` atuais |
| `POST /autenticacao/trocar-senha` | sessão | Troca a própria senha; as **outras** sessões caem |

### Usuários e sessões (`usuarios.gerenciar`)

| Método e caminho | Efeito |
|---|---|
| `GET /usuarios`, `POST /usuarios` | Listar (filtros `ativo`, `perfil`); criar com senha provisória (mostrada **uma vez**) |
| `GET /usuarios/{id}`, `PATCH /usuarios/{id}` | Ver; editar `nomeExibicao` e/ou `perfil` (revoga as sessões se o perfil muda) |
| `POST /usuarios/{id}/desativar`, `/reativar`, `/redefinir-senha` | Desativar (derruba as sessões), reativar, gerar nova senha provisória |
| `GET /usuarios/{id}/sessoes`, `DELETE /usuarios/{id}/sessoes`, `DELETE /sessoes/{id}` | Listar, revogar todas, revogar uma |

### Auditoria e estado da cadeia

| Método e caminho | Permissão | Efeito |
|---|---|---|
| `GET /eventos-auditoria` | `auditoria.ler` | Mais recentes primeiro; filtros `tipoEvento`, `idUsuarioAtor`, `resultado`, `desde`, `ate`; paginação por `antesDoId` |
| `GET /operacoes`, `GET /operacoes/{id}` | `operacoes.ler_todas` ou `operacoes.ler_proprias` | Histórico com autor e hash; o `GET` por id **confere a cadeia** se a operação está em aberto |
| `GET /blockchain/estado` | sessão | Rede, contrato, owner, pausa, tarifa e a conta operacional (endereço, se está autorizada) |

### Carteiras e governança (`carteiras.gerenciar`, `governanca.confirmar`)

| Método e caminho | Efeito |
|---|---|
| `GET /carteiras`, `POST /carteiras` | Listar com o estado **lido do contrato**; cadastrar endereço (EIP-55, não zero) e rótulo. Cadastrar **não autoriza** |
| `POST /governanca/transacoes` | Body `{ "hashTransacao": "0x…" }`. Confere na cadeia que é uma chamada do **owner** ao contrato (`setTarifa`, `autorizarOperador` ou `revogarOperador`) e registra. Repetir o mesmo hash devolve `200` sem duplicar |

### Operações pelo relayer (todas `idem.`)

| Método e caminho | Permissão | Função do contrato |
|---|---|---|
| `POST /medidores` | `medidores.registrar` | `registrarMedidor` (`idDispositivo`, `identidadeDispositivo` em texto; `versaoFirmware` inteiro). `resultado.idMedidor` quando confirmada |
| `PUT /medidores/{id}/cliente` | `cliente.associar` | `setClienteMedidor` (primeiro cliente) |
| `POST /medidores/{id}/troca-cliente` | `cliente.trocar` | `proporClienteMedidor` (aviso de 7 dias) |
| `POST /medidores/{id}/troca-cliente/aplicar` | `cliente.trocar` | `aplicarTrocaCliente` |
| `DELETE /medidores/{id}/troca-cliente` | `cliente.trocar` | `cancelarTrocaCliente` |
| `POST /medidores/{id}/ativar`, `/desativar` | `medidores.definir_ativo` | `ativarMedidor` / `desativarMedidor` |
| `PUT /medidores/{id}/versao-firmware` | `medidores.definir_versao_firmware` | `setVersaoFirmware` (informativa) |
| `POST /medidores/{id}/violacao/regularizar` | `violacao.regularizar` | `regularizarViolacao` (`motivo` obrigatório) |
| `POST /cobrancas` | `cobrancas.criar` | `criarCobranca` (`idMedidor`, `indiceLeituraInicial`, `indiceLeituraFinal`, `vencimento`). `resultado.idCobranca` |
| `POST /cobrancas/{id}/cancelar` | `cobrancas.cancelar` | `cancelarCobranca` (`motivo` obrigatório) |

`pausar`, `retomar`, `autorizarOracle`, `revogarOracle`, `setIdentidadeDispositivo`, `setTarifa`, `autorizarOperador` e `revogarOperador` **não têm rota de relayer**: são do owner (`docs/carteiras-e-relayer.md`).

### Saúde

| Caminho | Resposta |
|---|---|
| `GET /healthz` | `200 {"estado":"ok"}` (processo vivo) |
| `GET /readyz` | `200` só se tudo estiver `ok`; senão `503` com o detalhe por verificação (sem host, porta nem exceção) |

`readyz` responde `{"estado": "pronta" | "indisponivel", "verificacoes": {...}}` e confere: `banco`, `migracoes` (revisão esperada), `papel_banco` (não é superusuário, em produção), `rpc`, `contrato` (o contrato expõe `operadoresAutorizados`: um contrato antigo é recusado) e `relayer` (`ok`, `nao_autorizado`, `e_owner` ou `nao_configurado`).

## 3. Operações on-chain: como uma escrita acontece

```text
POST /medidores  (cookie + X-CSRF-Token + Origin + Idempotency-Key)
  1. sessão e permissão → 401/403
  2. chave de idempotência já usada? mesma operação → devolve a existente (200); corpo diferente → 409
  3. grava a operação como pendente (autor, parâmetros)
  4. eth_call (simulação): o contrato recusa? → falhou + erroContrato, 404/409/422, sem enviar nada
  5. [trava consultiva do PostgreSQL] nonce (pending) → assina localmente → grava nonce, hash e bytes → eth_sendRawTransaction
  6. espera o receipt (fora da trava):
       confirmado → 201 {estado: confirmada, hashTransacao, resultado}   revertido → falhou
       sem receipt a tempo → 202 {estado: desconhecida, hashTransacao}       (nunca reenvia com outra assinatura)
```

Estados: `pendente → enviada → confirmada | falhou`; `desconhecida` quando o receipt não chegou. `GET /operacoes/{id}` reconcilia as operações em aberto **sem criar transação nova**: confere o receipt; se o nó não conhece a transação, reenvia **os mesmos bytes** depois de `API_REENVIAR_APOS_SEGUNDOS` (30 s); depois de `API_DESCARTAR_OPERACAO_APOS_SEGUNDOS` (10 min) sem aparecer, marca `falhou (descartada)` e o usuário repete com uma nova chave. Se a cadeia foi recriada (`epoca_chain` diferente), a operação antiga vira `falhou (chain_reiniciada)`.

O dApp reaproveita a `Idempotency-Key` enquanto a falha for de rede ou de operação pendente, e a descarta quando a API dá uma resposta definitiva.

## 4. Exemplos (valores fictícios)

```sh
# login (a Origin precisa ser exatamente uma das permitidas)
curl -c jar -X POST https://distribuidora.exemplo.test/api/v1/autenticacao/entrar \
  -H 'Origin: https://distribuidora.exemplo.test' -H 'Content-Type: application/json' \
  -d '{"usuario":"maria","senha":"<senha>"}'
# → {"usuario":{"usuario":"maria","perfil":"funcionario",…},"permissoes":["cobrancas.criar",…],"tokenCsrf":"…"}

# cadastrar medidor
curl -b jar -X POST https://distribuidora.exemplo.test/api/v1/medidores \
  -H 'Origin: https://distribuidora.exemplo.test' -H 'X-CSRF-Token: <tokenCsrf>' \
  -H 'Idempotency-Key: cadastro-esp32-001' -H 'Content-Type: application/json' \
  -d '{"idDispositivo":"ESP32-001","identidadeDispositivo":"lumen-001","versaoFirmware":10400}'
# → 201 {"estado":"confirmada","hashTransacao":"0x…","resultado":{"idMedidor":4},"usuarioSolicitante":"maria",…}
# repetir o mesmo pedido, com a mesma chave → 200, mesma operação, nenhuma transação nova
```
