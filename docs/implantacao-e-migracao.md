# Implantação e migração do portal autenticado

> **Nada deste documento foi executado em produção.** A branch `feat/autenticacao-distribuidora` não foi mesclada e nenhum arquivo de deploy da VPS foi alterado. Este roteiro existe para a decisão humana de quando e como migrar.

## 1. Por que um merge em `main` hoje quebraria a VPS

1. **O deploy é automático.** Um push em `main` dispara `.github/workflows/deploy-vps.yml`, que reconstrói os serviços com o código novo.
2. **O contrato não é reimplantado.** `docker/scripts/vps-decide.sh` mantém qualquer contrato com bytecode e `owner()` correto, sem comparar bytecode. A VPS tem o contrato da migração de 2026-10-22 (correções SC-1 a SC-4). Duas mudanças de interface já estavam pendentes (`cancelBill`, da `v0.23.0`; e `registerMeter` com a versão informativa, da `v0.24.0`) e o papel de operador desta entrega é a terceira: elas só chegam por uma migração deliberada (`docs/seguranca.md` §4 e `docs/leitura-consolidada.md` §7). **Uma única migração cobre as três.**
3. **O novo Distributor exige a API.** Ele não abre mais por carteira: chama `/api` na mesma origem. A VPS não tem API, PostgreSQL nem rota `/api` no Caddy. Sem eles, o login do portal da VPS falha.
4. **A API recusa um contrato antigo.** `readyz` acusa `contract: invalid` quando o contrato não expõe `authorizedOperators`.

Conclusão: **migrar e mesclar precisam ser um passo planejado**, nesta ordem, com autorização explícita.

## 2. O que existe e o que falta para a VPS

| Item | Estado |
|---|---|
| Imagem da API (`services/api/Dockerfile`), migração Alembic, healthchecks, testes | Pronto; imagem construída e executada na pilha local (`docs/testes.md` §6) |
| Overlay **local** `compose.api.yaml` (Postgres, API, gateway, migração) e `up.sh` | Pronto e verificado |
| Serviços da API e do PostgreSQL em `compose.vps.yaml` | **Não escrito** (o arquivo não foi alterado) |
| Rota `/api/*` para a API no host do Distributor (Caddy) | **Não escrita** (`docker/caddy/Caddyfile` não foi alterado; CSP e hash do script inline precisam continuar conferindo) |
| Segredos da API na VPS (senhas do banco, chave do relayer) e passos no `deploy-vps.yml` | **Não existem** |
| Backup do PostgreSQL | **Não automatizado** (`docs/banco-de-dados.md` §6) |
| Owner fora da VPS | **Não aplicado** (§5) |

Configuração da API para produção (valores de exemplo): `API_ENVIRONMENT=production` (padrão), `API_ALLOWED_ORIGINS=https://distributor.<domínio>`, `API_TRUSTED_PROXY_HOPS=1` (atrás do Caddy), `API_RPC_URL=http://rpc-gateway:8080` (**nunca** o Anvil direto), `API_RELAYER_PRIVATE_KEY_FILE` apontando para um segredo montado, `API_COOKIE_SECURE` no padrão (`true`), sem `API_DOCS_ENABLED`. A API recusa subir com qualquer combinação insegura.

## 3. Roteiro de migração (para executar só com autorização)

**Antes**

1. CI verde na branch (contratos, firmware, Oracle, integração, API, Docker, segurança).
2. Decidir o destino do histórico de demonstração: ele **não** migra para o contrato novo (o Seed recria o cenário).
3. Backup da chain atual na VPS, como em 2026-10-22 (`anvil.json` e `vps.env` em um diretório 700/600) e, se já houver, do PostgreSQL.
4. Escrever e revisar as mudanças de infraestrutura da §2 (Postgres, API, segredos, Caddy, deploy) em uma PR própria, testadas com `docker compose … config -q` e uma subida isolada como a de `docs/testes.md` §6.

**Migração**

5. Gerar a chave do relayer fora do repositório, guardá-la como segredo (0400) na VPS e financiar **só o endereço** com gás (na chain controlada do Anvil, `anvil_setBalance` pelo container basta).
6. `./docker/scripts/vps-up.sh --fresh` (pede para digitar `apagar`): implanta o contrato novo, roda o Seed e reconstrói Oracle e frontends com o novo `ENERGY_REGISTRY_ADDRESS`. O Seed autoriza um operador **só** se `RELAYER_ADDRESS` chegar ao `contracts-init`, o que o `compose.vps.yaml` atual não faz: portanto, **autorize o relayer depois do deploy**, de uma destas formas:
   - pela tela **Carteiras** do portal, com a carteira do owner (importe a conta #0 derivada de `ANVIL_MNEMONIC` na carteira do titular), ou
   - como em 2026-10-27, com `cast send --unlocked` dentro do container do Anvil: `authorizeOperator(<endereço do relayer>)`.
7. Subir PostgreSQL e rodar o **job de migração** (`alembic upgrade head`); criar o primeiro administrador (`bootstrap-admin`, interativo).
8. Subir a API e conferir `GET /readyz` = `200` (banco, migrações, papel, RPC, contrato, relayer `ok`).
9. Entrar no portal, criar os usuários (Gerente, Funcionário) e conferir **Carteiras** (relayer autorizado) e **Operações**.
10. Cadastrar de novo o ESP32-001 pelo portal (medidor, versão informativa do firmware, cliente) e refazer o enrollment (apagar a NVS, token novo). O firmware `1.4.0` já gravado continua compatível com o Oracle.

**Depois**

11. Só então fazer o merge em `main`: o `deploy-vps.yml` encontrará o contrato novo e seguirá com "skip" na decisão Deploy/Seed.
12. Registrar o novo endereço e a data na seção "Estado da VPS" de `docs/seguranca.md`.

## 4. Verificação, rollback e backup

| Tema | Procedimento |
|---|---|
| Saúde | `GET /healthz` (processo) e `GET /readyz` (dependências). O healthcheck do container usa o `readyz` |
| Verificação pós-deploy | Login; `GET /chain/status` (relayer autorizado); uma operação de baixo risco por um Funcionário (por exemplo, cadastrar um medidor de teste); conferir **Operações** e **Auditoria** |
| Rollback da API | Voltar a imagem anterior (a API é sem estado fora do banco). **Não** use `alembic downgrade` em produção: ele apaga tabelas; restaure o backup do PostgreSQL |
| Rollback do contrato | Não existe: contratos não são atualizáveis. O contrato anterior continua no backup da chain; voltar significa apontar de novo para ele (e para o portal antigo) |
| Backup do PostgreSQL | Manual (`pg_dump`, `docs/banco-de-dados.md` §6). Não afirmamos backup automático. Teste a restauração antes de depender dela |
| Rotação do relayer | `docs/carteiras-e-relayer.md` §3 |
| Rede | A API só fala com o RPC Gateway e o PostgreSQL; o Anvil continua sem porta pública |

## 5. Pré-requisito para "owner fora da VPS" (não aplicado)

Hoje a conta #0 derivada de `ANVIL_MNEMONIC` é owner, chave do Oracle e conta de deploy (`deploy-seed.sh`, `vps-decide.sh`). Esta entrega mantém a chave do owner longe da API, do banco e do frontend, mas **não a retira da VPS**. Para retirá-la seria preciso (etapa opcional, que **altera o deploy de produção** e por isso só com aprovação):

1. fazer o deploy do contrato pela carteira do titular (via RPC Gateway), não por `cast`/`forge` com chave na VPS;
2. ensinar `vps-decide.sh` a conferir um `OWNER_ADDRESS` fornecido em vez de derivá-lo da mnemonic;
3. o owner autorizar o Oracle (`authorizeOracle`) e o relayer (`authorizeOperator`) por transações assinadas na carteira dele;
4. tirar o `ORACLE_PRIVATE_KEY` do owner do `.env` da VPS e dar ao Oracle uma conta própria, **diferente** do owner.

Enquanto isso não for feito, a afirmação correta é: a API, o banco, o frontend e o relayer não têm nem alcançam a chave do owner; a VPS ainda a tem por desenho do protótipo.

## 6. Reversão dos arquivos desta entrega

Nada em `compose.yaml`, `compose.vps.yaml`, `docker/caddy/`, `docker/nginx/default.conf`, `docker/scripts/vps-*.sh`, `docker/scripts/deploy-vps.sh` ou `deploy-vps.yml` foi alterado (`git diff` vazio nesses caminhos). `up.sh` (local) ganhou os passos da API e do PostgreSQL; o `ci.yml` ganhou o job `api` e verificações do overlay e da imagem.
