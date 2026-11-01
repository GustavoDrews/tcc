# Implantação e migração do portal autenticado e da `v0.28.0`

> **Executado na VPS em 2026-11-01** (registro em [`seguranca.md`](seguranca.md) §4). As seções 1 e 2 descrevem o estado anterior. Na execução, o roteiro da §3 teve três diferenças:
> - a VPS já rodava API e PostgreSQL da `v0.27.0`, então o passo 4 se aplicou (volume e `.docker/api.env` apagados juntos, com `pg_dump` no backup);
> - o `.docker/vps.env` antigo só tinha `ENERGY_REGISTRY_ADDRESS`, então a decisão foi `implantar:primeira-inicializacao`, e não `implantar:abi-antiga`; o efeito é o mesmo (contrato novo na mesma chain);
> - a CA de cliente da VPS fica no volume `tcc_client-ca` da própria VPS, não na estação local. O CSR foi assinado num contêiner com esse volume: `docker run --rm -e CA_CLIENTE_DIR=/certs/client-ca -v tcc_client-ca:/certs/client-ca -v <dir com o csr>:/w -v ~/Projects/tcc/services/oracle/scripts:/s:ro alpine:3.22 sh -c "apk add --no-cache -q bash openssl && bash /s/assinar-csr-cliente.sh /w/csr.pem ESP32-001 /w/cert.pem"`.
>
> O certificado tem ~930 bytes em base64. Mandado de uma vez enquanto o ESP32 conecta ao Wi-Fi, ele estoura o RX da serial (256 bytes), chega truncado e é recusado. Cole o `c:<base64>` só depois da linha `[WIFI] IP`.

## 1. Por que um merge em `main` hoje quebraria a VPS

1. **O deploy é automático.** Um push em `main` dispara `.github/workflows/deploy-vps.yml`, que reconstrói os serviços com o código novo.
2. **O contrato antigo não serve.** A VPS tem o `EnergyRegistry` da migração de 2026-10-22 (interface da `v0.23.0`, sem o papel de operador nem os nomes em pt-BR). Desde a `v0.28.0`, `docker/scripts/vps-decidir.sh` confere o getter `proximoIdMedidor()`: o contrato antigo cai em `implantar:abi-antiga`, e o `RegistroEnergia` é implantado **na mesma chain**, sem `--do-zero`. O antigo continua lá, legível com a ABI da `v0.27.0`.
3. **O novo Distributor exige a API.** Ele não abre mais por carteira: chama `/api` na mesma origem. A VPS não tem API, PostgreSQL nem rota `/api` no Caddy. Sem eles, o login do portal da VPS falha.
4. **A API recusa um contrato antigo.** `readyz` acusa `contrato: invalido` quando o contrato não expõe `operadoresAutorizados`.
5. **O firmware `1.4.0` deixa de falar com o Oracle.** O protocolo 2 (ADR 0012) mudou rotas, campos e o texto assinado; o ESP32-001 precisa ser regravado com a `2.0.0`.

Conclusão: **migrar e mesclar precisam ser um passo planejado**, nesta ordem, com autorização explícita.

## 2. O que existe e o que falta para a VPS

| Item | Estado |
|---|---|
| Imagem da API (`services/api/Dockerfile`), migração Alembic, healthchecks, testes | Pronto; imagem construída e executada na pilha local (`docs/testes.md` §6) |
| Overlay **local** `compose.api.yaml` (Postgres, API, gateway, migração) e `subir.sh` | Pronto e verificado |
| Serviços `postgres`, `migrate` (profile `init`) e `api` em `compose.vps.yaml` | **Escrito**: validado com `docker compose config -q` (inclusive `--profile init` e `tunnel`) e pelo CI; **não executado** |
| Rota `/api/*` para a API no host do Distributor (Caddy) | **Escrita**: `caddy validate` ok; só `/api/*` chega à API (`/healthz` e `/readyz` ficam internos); o resto segue para o dApp com a CSP de sempre (o hash do script inline não mudou). **Não executada** |
| Segredos da API na VPS (senhas do banco, chave do relayer) | **Gerados pelo `vps-subir.sh` na própria VPS**, uma vez, em `.docker/` (ignorado pelo git): `api.env` (0600) e `api/relayer.key` (0400). Nenhum segredo novo no GitHub. O formato do `cast wallet new --json` e a derivação do endereço por stdin foram conferidos com o Anvil local; `anvil_setBalance` e o fluxo completo **não** foram executados |
| Passos no `implantar-vps.sh` e no `deploy-vps.yml` | **Escritos**: o deploy confere `postgres` e `api` e o workflow testa que `/api/v1/autenticacao/eu` responde 401 (rota para a API) e que `/readyz` não é público. **Não executados** |
| Backup do PostgreSQL | **Não automatizado** (`docs/banco-de-dados.md` §6) |
| Owner fora da VPS | **Não aplicado** (§5) |

Configuração da API para produção (valores de exemplo): `API_AMBIENTE=producao` (padrão), `API_ORIGENS_PERMITIDAS=https://distributor.<domínio>`, `API_SALTOS_PROXY_CONFIAVEIS=1` (atrás do Caddy), `API_URL_RPC=http://rpc-gateway:8080` (**nunca** o Anvil direto), `API_CHAVE_PRIVADA_RELAYER_ARQUIVO` apontando para um segredo montado, `API_COOKIE_SEGURO` no padrão (`true`), sem `API_DOCS_HABILITADA`. A API recusa subir com qualquer combinação insegura.

## 3. Roteiro de migração para a `v0.28.0` (para executar só com autorização)

A `v0.28.0` junta as duas migrações que estavam pendentes: o portal autenticado (API e PostgreSQL na VPS) e a troca dos nomes para pt-BR (contrato, protocolo, API, banco e variáveis de ambiente). A chain da VPS **não** é apagada: o volume `tcc_anvil-state` e o histórico do medidor 4 no `EnergyRegistry` ficam como estão. Cada passo destrutivo pede confirmação na hora.

**Antes do merge**

1. CI verde no PR (contratos, firmware, Oracle, integração, API, Docker, segurança).
2. Na VPS, backup de `.env`, `.docker/` e do volume da chain (como em 2026-10-22: `anvil.json` e `vps.env` em um diretório 700/600).
3. Renomear as chaves do `.env` da VPS pela tabela de variáveis da [ADR 0012](adr/0012-identificadores-em-portugues.md) (`ANVIL_MNEMONIC` → `ANVIL_MNEMONICO`, `ORACLE_PRIVATE_KEY` → `ORACLE_CHAVE_PRIVADA`, `BROWSER_RPC_URL` → `URL_RPC_NAVEGADOR`, `PUBLIC_DOMAIN` → `DOMINIO_PUBLICO`, `PUBLISH_HOST` → `HOST_PUBLICACAO`, `CLOUDFLARE_TUNNEL_TOKEN` → `CLOUDFLARE_TOKEN_TUNEL`...). **Os valores não mudam**: com outra mnemônica o owner seria outro e o contrato antigo ficaria sem dono. O `vps-subir.sh` para com aviso se faltar `ANVIL_MNEMONICO`, `ORACLE_CHAVE_PRIVADA` ou `URL_RPC_NAVEGADOR`.
4. Se já existir um `.docker/api.env` com as chaves da `v0.27.0` (`API_MIGRATOR_PASSWORD`...), apagar o arquivo **e** o volume juntos (`docker compose stop api postgres`, `docker volume rm tcc_postgres-data`, `rm .docker/api.env`): as senhas são regeneradas coerentes com o volume novo. Na VPS de hoje não há PostgreSQL, então esse passo não se aplica. A chain e `.docker/api/relayer.key` não são tocados.

**Merge**

5. O `deploy-vps.yml` roda o `implantar-vps.sh` → `vps-subir.sh` sem `--do-zero`: `vps-decidir.sh` responde `implantar:abi-antiga` (ou `implantar:primeira-inicializacao`, se o `.docker/vps.env` antigo só tiver `ENERGY_REGISTRY_ADDRESS`) → `Implantacao.s.sol` + `DadosIniciais.s.sol` implantam o `RegistroEnergia` na mesma chain e **autorizam o relayer como operador** → saldo de gás do relayer → PostgreSQL → **job de migração** (revisão `ptbr0001`) → serviços → smoke test (`/api/v1/autenticacao/eu` → 401, `/readyz` não público, RPC Gateway recusando `eth_accounts` com `-32601`).
6. Se o relayer não ficar autorizado, o script só **avisa**; a autorização é do owner: tela **Carteiras** do portal (importe a conta #0 derivada de `ANVIL_MNEMONICO` na carteira do titular) ou `cast send --unlocked … autorizarOperador(<endereço do relayer>)` dentro do container do Anvil. Um deploy nunca reautoriza em silêncio um relayer revogado.

**Depois do merge**

7. Criar o primeiro administrador (interativo; a senha é pedida no terminal): `cd ~/Projects/tcc && set -a && . .docker/api.env && set +a && HOST_UID=$(id -u) HOST_GID=$(id -g) COMPOSE_FILE=compose.yaml:compose.vps.yaml docker compose run --rm api python -m tcc_api.cli criar-administrador --usuario <usuario>`.
8. Conferir a API: `docker compose ps` (api `healthy`; o healthcheck é o `/readyz`) e, de fora, `curl -i https://distributor.<domínio>/api/v1/autenticacao/eu` → `401`.
9. Entrar no portal, criar os usuários (Gerente, Funcionário) e conferir **Carteiras** (relayer autorizado) e **Operações**.
10. ESP32-001: `pio run -e esp32dev -t erase`, gravar a `2.0.0` (`pio run -e esp32dev -t upload`), cadastrar o medidor no portal (versão informativa `20000`, cliente), gerar o token (`npm run ativacao:criar -- --id-medidor <id>` no container do Oracle: `node dist/src/ativacao-cli.js`), assinar o CSR (`assinar-csr-cliente.sh`), importar o certificado e conferir uma leitura on-chain no contrato novo. O `DadosIniciais` ocupa os medidores 1 a 3, então o ESP32-001 volta a ser o 4.
11. Conferir que o contrato antigo continua legível no endereço antigo com a ABI da `v0.27.0` (`git show v0.27.0:packages/abi/EnergyRegistry.json`), por exemplo `cast call <endereço antigo> "getLatestReading(uint256)" 4`.
12. Registrar o endereço novo e a data na seção "Estado da VPS" de `docs/seguranca.md`.

**Localmente:** `docker compose stop api postgres`, `docker volume rm tcc_postgres-data`, `rm .docker/api.env`, atualizar o `.env` (mesma tabela) e o `firmware/esp32/src/segredos.h` (a partir de `segredos.example.h.template`), depois `./docker/scripts/subir.sh`. O `subir.sh` recria o Anvil local de qualquer forma.

**Riscos:** entre o merge e o passo 10, o medidor 4 não envia leituras (o firmware antigo recebe 404). O histórico do medidor 4 fica no contrato antigo; o novo começa do zero. Usuários e auditoria de uma instalação da `v0.27.0` não são migrados (o banco é recriado).

## 4. Verificação, rollback e backup

| Tema | Procedimento |
|---|---|
| Saúde | `GET /healthz` (processo) e `GET /readyz` (dependências). O healthcheck do container usa o `readyz` |
| Verificação pós-deploy | Login; `GET /blockchain/estado` (relayer autorizado); uma operação de baixo risco por um Funcionário (por exemplo, cadastrar um medidor de teste); conferir **Operações** e **Auditoria** |
| Rollback da API | Voltar a imagem anterior (a API é sem estado fora do banco). **Não** use `alembic downgrade` em produção: ele apaga tabelas; restaure o backup do PostgreSQL |
| Rollback do contrato | Não existe: contratos não são atualizáveis. O contrato anterior continua no backup da chain; voltar significa apontar de novo para ele (e para o portal antigo) |
| Backup do PostgreSQL | Manual (`pg_dump`, `docs/banco-de-dados.md` §6). Não afirmamos backup automático. Teste a restauração antes de depender dela |
| Rotação do relayer | `docs/carteiras-e-relayer.md` §3 |
| Rede | A API só fala com o RPC Gateway e o PostgreSQL; o Anvil continua sem porta pública |

## 5. Pré-requisito para "owner fora da VPS" (não aplicado)

Hoje a conta #0 derivada de `ANVIL_MNEMONICO` é owner, chave do Oracle e conta de deploy (`implantar-contrato.sh`, `vps-decidir.sh`). Esta entrega mantém a chave do owner longe da API, do banco e do frontend, mas **não a retira da VPS**. Para retirá-la seria preciso (etapa opcional, que **altera o deploy de produção** e por isso só com aprovação):

1. fazer o deploy do contrato pela carteira do titular (via RPC Gateway), não por `cast`/`forge` com chave na VPS;
2. ensinar `vps-decidir.sh` a conferir um `OWNER_ADDRESS` fornecido em vez de derivá-lo da mnemonic;
3. o owner autorizar o Oracle (`autorizarOracle`) e o relayer (`autorizarOperador`) por transações assinadas na carteira dele;
4. tirar o `ORACLE_CHAVE_PRIVADA` do owner do `.env` da VPS e dar ao Oracle uma conta própria, **diferente** do owner.

Enquanto isso não for feito, a afirmação correta é: a API, o banco, o frontend e o relayer não têm nem alcançam a chave do owner; a VPS ainda a tem por desenho do protótipo.

## 6. Reversão dos arquivos desta entrega

A entrega do portal (PR #37) não alterou os arquivos de deploy da VPS. A PR de infraestrutura (`feat/infra-vps-api`) alterou `compose.vps.yaml`, `docker/caddy/Caddyfile`, `docker/scripts/vps-subir.sh`, `docker/scripts/implantar-vps.sh`, `deploy-vps.yml` e `ci.yml`; `compose.yaml` e `docker/nginx/` ficaram intactos. Reverter é desfazer essa PR: depois disso o `vps-subir.sh` volta a subir só Anvil, Oracle, frontends, gateway e Caddy. Os volumes `postgres-data` e os arquivos `.docker/api.env` e `.docker/api/relayer.key` criados na VPS **não** são apagados por isso; remova-os à mão se quiser (`docker volume rm tcc_postgres-data`).
