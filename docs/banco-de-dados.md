# Banco de dados da API (PostgreSQL)

Estado **implementado** em `services/api/migrations/versions/0001_esquema_inicial.py` e `services/api/src/tcc_api/modelos.py`. PostgreSQL 18, acessado por SQLAlchemy 2 (`psycopg` 3) e migrado por Alembic.

## 1. O que o banco guarda (e o que não guarda)

O banco é **operacional**: quem entra, o que pediu, o que a API fez em nome de quem. **Medidores, clientes, leituras, cobranças e pagamentos não são espelhados**: a fonte de verdade é o contrato `RegistroEnergia`, e o portal lê tudo direto do RPC. Isso evita um segundo estado que poderia divergir da cadeia.

| Dado | Fonte de verdade |
|---|---|
| Usuários, senhas (hash), perfis, sessões | PostgreSQL |
| Quem pediu cada operação, parâmetros, transação, estado | PostgreSQL (`operacoes_chain`) |
| Trilha de auditoria | PostgreSQL (`eventos_auditoria`, append-only) |
| Rótulo de uma carteira de operador | PostgreSQL (`carteiras`) |
| **Se a carteira é operador**, medidores, clientes, leituras, cobranças, tarifa | **Contrato** |
| Chave privada do relayer, chave do owner | **Nunca no banco** (arquivo de segredo / carteira externa) |

## 2. Modelo

```mermaid
erDiagram
    usuarios ||--o{ sessoes : "tem"
    usuarios ||--o{ carteiras : "cadastra"
    usuarios ||--o{ operacoes_chain : "pede"
    usuarios ||--o{ eventos_auditoria : "gera"
    usuarios ||--o{ usuarios : "cria / desativa"

    usuarios {
        uuid id PK
        varchar usuario UK "minúsculo, 3-64"
        varchar nome_exibicao
        enum perfil "administrador | gerente | funcionario"
        text hash_senha "Argon2id (PHC)"
        bool precisa_trocar_senha
        bool ativo
        timestamptz ultimo_login_em
    }
    sessoes {
        uuid id PK
        uuid id_usuario FK
        bytea hash_token UK "SHA-256 do token do cookie"
        timestamptz expira_inatividade_em
        timestamptz expira_em
        timestamptz revogada_em
        varchar motivo_revogacao
    }
    carteiras {
        uuid id PK
        varchar endereco UK "EIP-55, não zero"
        varchar rotulo
        uuid criado_por FK
    }
    operacoes_chain {
        uuid id PK
        enum tipo "11 do relayer + 3 do owner"
        enum estado "pendente|enviada|confirmada|falhou|desconhecida"
        uuid solicitado_por FK
        varchar chave_idempotencia "UK com solicitado_por"
        bytea hash_pedido
        jsonb parametros
        varchar epoca_chain
        varchar hash_transacao
        bytea transacao_assinada
    }
    eventos_auditoria {
        bigint id PK
        timestamptz ocorrido_em
        uuid id_usuario_ator FK
        varchar tipo_evento
        enum resultado "sucesso|negado|falha"
        jsonb detalhes
    }
    tentativas_limitadas {
        bigint id PK
        varchar chave "hash de usuário+IP ou do IP"
        timestamptz ocorrida_em
    }
```

## 3. Dicionário de dados

Os "enums" abaixo são `VARCHAR` com `CHECK` (sem tipo nativo do PostgreSQL): acrescentar um valor é uma migração simples.

### `usuarios`
Sem `DELETE`: usuário é desativado, e as chaves estrangeiras são `RESTRICT` (o histórico nunca perde o autor).

| Coluna | Tipo | Observação |
|---|---|---|
| `id` | uuid PK | `gen_random_uuid()` |
| `usuario` | varchar(64) | único; `CHECK ^[a-z0-9][a-z0-9._-]{2,63}$` |
| `nome_exibicao` | varchar(120) | |
| `perfil` | texto com `CHECK` (`perfil_usuario`) | `administrador`, `gerente`, `funcionario` |
| `hash_senha` | text | string PHC do Argon2id; nunca a senha |
| `precisa_trocar_senha` | bool | `true` na criação e na redefinição |
| `ativo` / `desativado_em` / `desativado_por` | bool / timestamptz / uuid | `CHECK` mantém os três coerentes |
| `senha_alterada_em`, `ultimo_login_em`, `criado_em`, `criado_por` | | |

### `sessoes`
| Coluna | Observação |
|---|---|
| `hash_token` | `bytea`, único, `CHECK octet_length = 32`. Só o SHA-256 do token. O token CSRF é derivado por HMAC e **não** é gravado |
| `expira_inatividade_em`, `expira_em` | prazos ocioso (30 min) e absoluto (8 h) |
| `revogada_em`, `motivo_revogacao` | `logout`, `senha_alterada`, `perfil_alterado`, `desativado`, `senha_redefinida`, `revogada_pelo_administrador` |
| `ip`, `user_agent` | para o administrador reconhecer a sessão (truncados) |

Índice parcial das sessões ativas por usuário (`revogada_em IS NULL`).

### `carteiras`
Só endereço, rótulo e autor. `CHECK` de formato e não zero; índice único em `lower(address)`. **Autorizar** um endereço não é gravar aqui: é uma transação do owner (`docs/carteiras-e-relayer.md`).

### `operacoes_chain`
Um pedido de um funcionário à cadeia (ou uma transação do owner registrada por um administrador).

| Coluna | Observação |
|---|---|
| `tipo` | `registrar_medidor`, `set_cliente_medidor`, `propor_cliente_medidor`, `aplicar_troca_cliente`, `cancelar_troca_cliente`, `ativar_medidor`, `desativar_medidor`, `set_versao_firmware`, `regularizar_violacao`, `criar_cobranca`, `cancelar_cobranca` (relayer) e `set_tarifa`, `autorizar_operador`, `revogar_operador` (owner) |
| `estado` | `pendente → enviada → confirmada \| falhou`; `desconhecida` quando o receipt não chegou a tempo |
| `solicitado_por` | `NOT NULL`: toda operação tem autor |
| `chave_idempotencia`, `hash_pedido` | única por `(solicitado_por, chave_idempotencia)`; mesma chave com corpo diferente = `409` |
| `parametros` | jsonb **sem segredos** (endereços, ids, motivos) |
| `epoca_chain` | identifica a cadeia (id, hash do bloco 0, contrato): recriar o Anvil com o banco intacto não confunde operações antigas com novas |
| `endereco_assinante`, `nonce`, `transacao_assinada`, `hash_transacao`, `numero_bloco` | a transação assinada é gravada **antes** do envio |
| `resultado` | jsonb (`idMedidor`, `idCobranca`, ou `erroContrato` quando falhou) |
| `codigo_erro`, `mensagem_erro` | falhas |

Restrições: `hash_transacao` com formato; `estado IN (enviada, confirmada, desconhecida)` exige `hash_transacao`; **índice único parcial** em `hash_transacao` onde `estado <> 'falhou'` (um retry idêntico reproduz os mesmos bytes e o mesmo hash, e a tentativa anterior falhada não bloqueia).

### `eventos_auditoria`
Trilha **append-only**: triggers `eventos_auditoria_sem_update_delete` (linha) e `eventos_auditoria_sem_truncate` (comando) recusam `UPDATE`, `DELETE` e `TRUNCATE` até para o dono da tabela, e o papel da aplicação nem recebe essas permissões. `detalhes` só recebe chaves permitidas: nunca senha, token, cookie ou chave privada.

| Evento | Quando |
|---|---|
| `autenticacao.login.sucesso` / `.falha` / `.bloqueado` | login |
| `autenticacao.logout`, `autenticacao.senha.alterada`, `autenticacao.senha.falha_troca` | sessão e senha |
| `autorizacao.negada` | permissão negada (com permissão, método e caminho) |
| `usuario.criado`, `.atualizado`, `.perfil_alterado`, `.desativado`, `.reativado`, `.senha_redefinida`, `.sessoes_revogadas`, `sessao.revogada` | administração |
| `carteira.registrada`, `governanca.confirmada` | carteiras e transações do owner |
| `operacao.enviada` / `.confirmada` / `.falhou` / `.desconhecida` | cada transição de uma operação |
| `inicializacao.administrador_criado` | primeiro administrador |

Falhas e negações são gravadas em transação própria, para o registro sobreviver ao erro da requisição.

### `tentativas_limitadas`
Falhas de login recentes. `chave` é um hash (usuário+IP, ou só IP). A aplicação tem `INSERT`, `SELECT` e `DELETE` (limpeza da janela).

## 4. Papéis do banco

| Papel | Quem usa | Permissões |
|---|---|---|
| `postgres` (superusuário) | Só a criação do cluster (script de inicialização) | Tudo; **não** é usado pela API |
| `tcc_migrador` | Job de migração (`API_URL_BANCO_MIGRADOR`) | Dono do banco e do esquema; roda o Alembic |
| `tcc_app` | A API em execução (`API_URL_BANCO`) | `SELECT/INSERT/UPDATE` em `usuarios`, `sessoes`, `carteiras`, `operacoes_chain`; **só `SELECT/INSERT`** em `eventos_auditoria`; `SELECT/INSERT/DELETE` em `tentativas_limitadas`; `SELECT` em `alembic_version` |

`/readyz` falha em produção se a API estiver conectada com um superusuário (`papel_banco: superusuario`). A migração concede o menor privilégio a `API_PAPEL_APP` (padrão `tcc_app`) e **falha se o papel não existir**: o script `docker/postgres/init-roles.sh` cria os dois papéis na criação do cluster.

## 5. Migração

A migração é um **job explícito**: a API nunca migra o banco ao subir (`/readyz` acusa `migracoes: desatualizada` se a revisão do banco for diferente da esperada).

```sh
# local (Docker): feito por ./docker/scripts/subir.sh
docker compose --profile init run --rm migrate
# fora do Docker
cd services/api
API_URL_BANCO_MIGRADOR=<url do papel dono> API_PAPEL_APP=tcc_app uv run alembic upgrade head
uv run alembic downgrade base     # desfaz (apaga as tabelas: só em desenvolvimento)
uv run alembic check              # o modelo e a migração estão iguais?
```

Sem `API_URL_BANCO_MIGRADOR` o Alembic para (não há valor padrão, para nunca migrar um banco por engano). O modo offline não é suportado. Os testes de integração cobrem subida, descida, subida de novo e `alembic check` (`tests/integration/test_migracoes.py`).

## 6. Backup e restauração

O projeto **não tem backup automático**. Os dados que importam são os de `usuarios`, `sessoes`, `operacoes_chain` e `eventos_auditoria`; o restante se refaz da cadeia. Procedimento manual de referência (ajuste host e papel):

```sh
pg_dump --format=custom --file=tcc_api.dump "postgresql://<superusuário>@<host>/tcc_api"
# restaurar em um banco novo, já com os papéis tcc_migrador e tcc_app criados:
pg_restore --no-owner --role=tcc_migrador --dbname="postgresql://<superusuário>@<host>/tcc_api_novo" tcc_api.dump
```

Depois de restaurar, rode `alembic upgrade head` (no-op se a revisão for a mesma) e confira `GET /readyz`. Teste a restauração antes de depender dela: nenhum restore foi exercitado neste repositório.

## 7. Dados de teste

Os testes **nunca** usam `API_URL_BANCO`: exigem `TESTE_URL_BANCO`, sem valor padrão, com o nome do banco terminando em `_test` e host local. Cada teste ganha um banco novo clonado de um modelo já migrado e removido no fim (`docs/testes.md`).
