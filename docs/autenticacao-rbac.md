# Autenticação, sessão e perfis (RBAC) do portal da distribuidora

Estado **implementado** em `services/api` (FastAPI) e consumido por `apps/distributor`. O código é a fonte de verdade; este documento descreve o que ele faz. Contexto e decisões: `docs/adr/`.

O portal da distribuidora deixou de abrir por carteira. Funcionários entram com **usuário e senha**; a API identifica o funcionário, aplica o perfil e executa as operações on-chain com uma conta operacional própria (`docs/carteiras-e-relayer.md`). O dApp do Cliente continua usando só a carteira do cliente e **não foi alterado**.

## 1. Cinco identidades que não se confundem

| Identidade | O que é | Onde vive | Como se prova |
|---|---|---|---|
| Usuário do portal | Funcionário da distribuidora | PostgreSQL (`users`) | Senha (Argon2id) e sessão |
| Perfil e permissões | Administrador, Gerente ou Funcionário | Código (`security/rbac.py`) e `users.role` | Decisão da API a cada requisição |
| Carteira de operador | Endereço autorizado no contrato | `carteiras` (só rótulo) e `operadoresAutorizados` (autoridade) | Transação assinada pelo owner |
| Conta operacional (relayer) | Chave que a API usa para assinar | Arquivo de segredo montado na API | Assina localmente as transações |
| Owner do contrato | `owner()` imutável | Carteira externa do titular | Assina no navegador do titular |

`users` **não tem coluna de carteira**: usuário e identidade blockchain são independentes. Ser Administrador no portal não torna ninguém owner do contrato, e vice-versa.

## 2. Primeiro administrador

Não existe cadastro público nem usuário padrão. O primeiro administrador nasce de um comando do operador:

```sh
# local (Docker): a senha é pedida no terminal, nunca em argumento, variável ou log
COMPOSE_FILE=compose.yaml:compose.api.yaml docker compose run --rm api python -m tcc_api.cli criar-administrador --usuario <usuario>
# fora do Docker: cd services/api && uv run python -m tcc_api.cli criar-administrador --usuario <usuario>
```

- Recusa-se a rodar sem terminal interativo (a senha não vem de pipe nem de variável).
- Recusa-se se **já existir qualquer administrador** (trava consultiva do PostgreSQL contra duas execuções simultâneas) e grava `inicializacao.administrador_criado` na auditoria.
- Os demais usuários são criados pelo administrador na tela **Usuários**, com uma senha provisória gerada pelo servidor e mostrada **uma única vez**; o usuário é obrigado a trocá-la no primeiro acesso (`precisa_trocar_senha`).

## 3. Senhas

| Regra | Valor |
|---|---|
| Armazenamento | Somente o hash **Argon2id** (`argon2-cffi`, string PHC com parâmetros e sal). Não há armazenamento reversível |
| Custos | Padrão de 3 iterações, 64 MiB e paralelismo 4 (`API_ARGON2_*`); os testes reduzem os custos |
| Tamanho | 12 a 128 caracteres (comprimento vale mais que composição, NIST SP 800-63B) |
| Recusadas | Só espaços; senha que contém o nome de usuário |
| Normalização | NFKC antes do hash (a mesma senha digitada com composições Unicode diferentes é a mesma) |
| Rehash | Se os custos aumentarem, o hash é refeito no próximo login bem-sucedido |
| Usuário inexistente | A API verifica contra um hash fictício com os mesmos custos: o tempo de resposta não revela se o usuário existe |

## 4. Sessão

| Item | Implementação |
|---|---|
| Token | Opaco, 256 bits (`secrets.token_urlsafe(32)`), no cookie `HttpOnly`, `SameSite=Strict`, `Path=/`. Produção: `Secure` e prefixo `__Host-` (cookie preso ao host exato, sem `Domain`). Desenvolvimento sem HTTPS: `API_COOKIE_SEGURO=false`, cookie `sessao` |
| No banco | Só o **SHA-256** do token (`sessoes.hash_token`). Vazar o banco não entrega sessões |
| Expiração | Ociosa de 30 min (desliza no máximo uma vez por minuto) e absoluta de 8 h (`API_SESSION_*`). Não há "lembrar-me" |
| Revogação | Logout; troca da própria senha (as **outras** sessões caem); mudança de perfil; desativação; redefinição de senha; revogação por um administrador. A desativação vale na hora: cada requisição consulta o banco |
| Navegador | Nada em `localStorage`: o dApp guarda só o estado em memória e o token CSRF |
| Origem | O dApp chama `/api` na **mesma origem** (proxy do Vite em dev, nginx do distributor no compose). Não há CORS |

### CSRF e origem

Toda requisição que escreve (`POST`, `PUT`, `PATCH`, `DELETE`) exige, além do cookie:

1. cabeçalho `X-CSRF-Token` com o token da sessão (HMAC do token do cookie, entregue por `/autenticacao/entrar` e `/autenticacao/eu`; nada é gravado no banco);
2. cabeçalho `Origin` **exatamente igual** a uma entrada de `API_ORIGENS_PERMITIDAS` (os hosts `client.` e `distributor.` são do mesmo *site*, então `SameSite=Strict` sozinho não basta);
3. `Sec-Fetch-Site` diferente de `cross-site` e `same-site`, quando o navegador o envia.

### Limite de tentativas e anti-enumeração

- Falhas de login são contadas por **par usuário+IP** (5 em 15 min) e por **IP** (30 em 15 min), na tabela `tentativas_limitadas`. A chave é um hash: o nome de usuário nunca é gravado em claro ali.
- A resposta é a mesma para usuário inexistente, senha errada e usuário desativado (`401 credenciais_invalidas`), e o bloqueio é o mesmo `429 tentativas_demais` nos três casos. Não há bloqueio permanente da conta: um atacante não consegue travar um funcionário de fora.
- O IP vem do socket ou, atrás de proxy nosso, da N-ésima entrada de `X-Forwarded-For` contada **da direita** (`API_SALTOS_PROXY_CONFIAVEIS`); o que o cliente escreveu à esquerda é ignorado.

### Troca de senha provisória

Com `precisaTrocarSenha = true`, todas as rotas de negócio respondem `403 troca_senha_obrigatoria`; só `/autenticacao/*` funciona. O dApp mostra a tela "Defina a sua senha" e não monta o portal.

## 5. Perfis e permissões

Três perfis, com listas **explícitas** de permissões no código (`security/rbac.py`); a API **nega por padrão** e a interface só consome a lista que `GET /api/v1/autenticacao/eu` devolve. Um teste percorre todas as rotas e reprova qualquer uma sem permissão declarada.

- **Administrador**: tudo do Gerente, mais usuários, sessões, auditoria, carteiras de operador, tarifa e registro das transações assinadas pelo owner.
- **Gerente**: relatórios, consulta de clientes e medidores, e as operações corretivas já suportadas (cancelar cobrança, ativar/desativar, regularizar violação, trocar cliente com aviso, corrigir a versão informativa do firmware).
- **Funcionário**: cadastrar medidor, associar o primeiro cliente e gerar cobranças (individual e em lote). Vê só as próprias operações.

<!-- matriz-rbac:inicio -->
| Permissão | Administrador | Gerente | Funcionário |
|---|---|---|---|
| `usuarios.gerenciar` | ✔ | — | — |
| `auditoria.ler` | ✔ | — | — |
| `carteiras.gerenciar` | ✔ | — | — |
| `governanca.confirmar` | ✔ | — | — |
| `medidores.registrar` | ✔ | ✔ | ✔ |
| `cliente.associar` | ✔ | ✔ | ✔ |
| `cobrancas.criar` | ✔ | ✔ | ✔ |
| `cobrancas.cancelar` | ✔ | ✔ | — |
| `medidores.definir_ativo` | ✔ | ✔ | — |
| `medidores.definir_versao_firmware` | ✔ | ✔ | — |
| `violacao.regularizar` | ✔ | ✔ | — |
| `cliente.trocar` | ✔ | ✔ | — |
| `operacoes.ler_todas` | ✔ | ✔ | — |
| `operacoes.ler_proprias` | ✔ | ✔ | ✔ |
| `medidores.ler` | ✔ | ✔ | ✔ |
| `cobrancas.ler` | ✔ | ✔ | ✔ |
| `relatorios.ler` | ✔ | ✔ | — |
| `tarifa.definir` | ✔ | — | — |
<!-- matriz-rbac:fim -->

A tabela acima é gerada por `uv run python -m tcc_api.cli imprimir-matriz-rbac` e **conferida por teste** (`tests/unit/test_docs_sincronia.py`): se o código mudar e este bloco não, o teste falha. O dApp tem uma cópia em `apps/distributor/src/test/permissoesPerfis.json`, conferida do mesmo modo.

### O que cada permissão faz

| Permissão | Efeito |
|---|---|
| `usuarios.gerenciar` | Criar, editar perfil e nome, desativar, reativar e redefinir senha de usuários; listar e revogar sessões |
| `auditoria.ler` | Consultar a trilha de auditoria |
| `carteiras.gerenciar` | Cadastrar e listar carteiras de operador (com o estado lido do contrato) |
| `governanca.confirmar` | Registrar na API uma transação assinada pelo owner (tarifa, autorizar/revogar operador) |
| `medidores.registrar` | `registrarMedidor` |
| `cliente.associar` | `setClienteMedidor` (primeiro cliente; o fluxo do wizard usa junto de `medidores.registrar`) |
| `cobrancas.criar` / `cobrancas.cancelar` | `criarCobranca` / `cancelarCobranca` |
| `medidores.definir_ativo` | `ativarMedidor` / `desativarMedidor` |
| `medidores.definir_versao_firmware` | `setVersaoFirmware` (campo informativo) |
| `violacao.regularizar` | `regularizarViolacao` (motivo obrigatório, gravado em evento público) |
| `cliente.trocar` | `proporClienteMedidor`, `cancelarTrocaCliente`, `aplicarTrocaCliente` (aviso de 7 dias no contrato) |
| `operacoes.ler_todas` / `operacoes.ler_proprias` | Histórico de operações de todos / só as próprias |
| `medidores.ler`, `cobrancas.ler`, `relatorios.ler` | Telas de leitura (dados que já são públicos no RPC; ver limites) |
| `tarifa.definir` | Mostrar o formulário de tarifa; a transação é assinada pelo owner no navegador |

### Proteções de administração

- Ninguém altera o **próprio perfil** nem se desativa.
- O **último administrador ativo** não pode ser desativado nem rebaixado.
- Corpos de requisição rejeitam campos desconhecidos: um `perfil` enviado onde não é esperado vira `422`, não é ignorado.
- Mudar o perfil, desativar ou redefinir a senha revoga as sessões afetadas.

## 6. Limites honestos

1. **Interface não é autorização.** Esconder um botão organiza a tela; quem decide é a API (HTTP) e, por baixo, o contrato. Os testes de interface conferem a organização; os de API conferem a decisão.
2. **Leituras on-chain são públicas.** Medidores, clientes (endereços), leituras e cobranças estão no RPC, que qualquer um consulta. O RBAC de leitura (`medidores.ler`, `relatorios.ler`...) é só organização do portal. O que a API protege de verdade: usuários, sessões, carteiras, operações, auditoria e **todas as escritas**.
3. **Carteira autorizada fora da API.** Se o administrador autorizar como operador uma carteira que **não** é a conta operacional da API, essa carteira opera o contrato direto, fora deste RBAC e da trilha. A tela avisa; autorize só a conta operacional (e uma reserva para rotação).
4. **Sem MFA e sem recuperação de senha por e-mail.** Quem perde a senha pede ao administrador uma redefinição; o último administrador depende de acesso ao banco/CLI. Fica no roadmap.
5. **Desativar medidor não é cortar energia.** `desativarMedidor` só bloqueia o registro de novas leituras; não existe relé nem atuador no protótipo.
