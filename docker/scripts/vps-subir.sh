#!/usr/bin/env bash
# Sobe (ou atualiza) o ambiente da VPS. Idempotente: preserva o estado do Anvil e o contrato já implantado.
#   ./docker/scripts/vps-subir.sh             # sobe/atualiza mantendo o estado
#   ./docker/scripts/vps-subir.sh --do-zero   # apaga o estado do Anvil e reimplanta (pede confirmação)
# Nunca imprime segredo.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

export COMPOSE_FILE="compose.yaml:compose.vps.yaml"
ARQUIVO_ENV_VPS=".docker/vps.env"
ARQUIVO_ENV_API=".docker/api.env"
ARQUIVO_CHAVE_RELAYER=".docker/api/relayer.key"
DO_ZERO=0
[[ "${1:-}" == "--do-zero" ]] && DO_ZERO=1

if [[ ! -f .env ]]; then
    echo "Arquivo .env ausente. Crie-o a partir de .env.example." >&2
    exit 1
fi

# Confere só a presença das chaves, sem ler os valores.
ausentes=()
for chave in ANVIL_MNEMONICO ORACLE_CHAVE_PRIVADA URL_RPC_NAVEGADOR; do
    if ! grep -Eq "^${chave}=.+" .env; then ausentes+=("$chave"); fi
done
if ((${#ausentes[@]} > 0)); then
    echo "Variáveis obrigatórias ausentes ou vazias no .env: ${ausentes[*]}" >&2
    exit 1
fi
# Tunnel da Cloudflare só com COMPOSE_PROFILES=tunnel (no ambiente ou no .env); aí o token é obrigatório.
TUNEL=0
if [[ ",${COMPOSE_PROFILES:-$(sed -n 's/^COMPOSE_PROFILES=//p' .env)}," == *,tunnel,* ]]; then TUNEL=1; fi
if ((TUNEL)) && ! grep -Eq '^CLOUDFLARE_TOKEN_TUNEL=.+' .env; then
    echo "COMPOSE_PROFILES inclui tunnel, mas CLOUDFLARE_TOKEN_TUNEL está vazio no .env." >&2
    exit 1
fi
if grep -Eq '^URL_RPC_NAVEGADOR=http://(127\.0\.0\.1|localhost)' .env; then
    echo "URL_RPC_NAVEGADOR aponta para localhost; na VPS use o hostname público (https://rpc.<domínio>)." >&2
    exit 1
fi

mkdir -p .docker/api
export HOST_UID="$(id -u)" HOST_GID="$(id -g)"

# Senhas do banco: geradas uma vez e guardadas só em .docker/ (fora do git, 0600). O volume do PostgreSQL guarda os
# papéis criados com elas: apagar este arquivo exige apagar o volume junto (docker volume rm tcc_postgres-data).
if [[ ! -s "$ARQUIVO_ENV_API" ]]; then
    aleatorio() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
    # O redirecionamento fica dentro do subshell: fora dele, o arquivo nasceria com o umask do shell (0664).
    (
        umask 077
        {
            echo "POSTGRES_PASSWORD=$(aleatorio)"
            echo "API_SENHA_MIGRADOR=$(aleatorio)"
            echo "API_SENHA_APP=$(aleatorio)"
        } > "$ARQUIVO_ENV_API"
    )
fi
# Arquivo da v0.27.0 (API_MIGRATOR_PASSWORD...): não dá para reaproveitar sem o volume antigo, então para aqui.
if ! grep -q '^API_SENHA_MIGRADOR=' "$ARQUIVO_ENV_API"; then
    echo "$ARQUIVO_ENV_API ainda tem as chaves antigas. Siga docs/implantacao-e-migracao.md: apague o volume" >&2
    echo "tcc_postgres-data e este arquivo juntos, depois rode de novo." >&2
    exit 1
fi
set -a
# shellcheck disable=SC1090
source "$ARQUIVO_ENV_API"
set +a

if ((DO_ZERO)); then
    read -r -p "Isto APAGA o estado do Anvil e reimplanta o contrato. Digite 'apagar' para confirmar: " resposta
    [[ "$resposta" == "apagar" ]] || { echo "Cancelado." >&2; exit 1; }
    docker compose down --remove-orphans
    docker volume rm tcc_anvil-state 2>/dev/null || true
    rm -f "$ARQUIVO_ENV_VPS"
fi

echo "==> Anvil (persistente)"
docker compose up -d --wait anvil

# Conta operacional (relayer) da API: chave própria desta VPS, gerada uma vez e guardada só em .docker/api (0400).
# Nunca é a chave do owner (conta #0 do Anvil), que não entra na API. A chave nunca é impressa.
if [[ ! -s "$ARQUIVO_CHAVE_RELAYER" ]]; then
    echo "==> Gerando a chave do relayer (fora do repositório)"
    # --json: saída estável do cast (o texto legível vai para o stderr e muda entre versões).
    gerada="$(docker compose exec -T anvil cast wallet new --json 2>/dev/null)"
    chave_relayer="$(printf '%s\n' "$gerada" | sed -n 's/.*"private_key":"\(0x[0-9a-fA-F]\{64\}\)".*/\1/p' | head -n 1)"
    [[ "$chave_relayer" =~ ^0x[0-9a-fA-F]{64}$ ]] || { echo "Não foi possível gerar a chave do relayer." >&2; exit 1; }
    (umask 077; printf '%s' "$chave_relayer" > "$ARQUIVO_CHAVE_RELAYER")
    chmod 400 "$ARQUIVO_CHAVE_RELAYER"
    unset gerada chave_relayer
fi
# A chave entra no container pelo stdin (não aparece nos argumentos do host); sai só o endereço, que é público.
ENDERECO_RELAYER="$(docker compose exec -T anvil sh -c 'cast wallet address --private-key "$(cat)"' < "$ARQUIVO_CHAVE_RELAYER")"
[[ "$ENDERECO_RELAYER" =~ ^0x[0-9a-fA-F]{40}$ ]] || { echo "Endereço do relayer inválido." >&2; exit 1; }
export ENDERECO_RELAYER

echo "==> Certificados (hostnames reais)"
docker compose run --rm certs-init

# Decide pelo estado real do Anvil: endereço salvo, bytecode, owner() igual à conta #0 e ABI do RegistroEnergia.
# Qualquer falha leva a Implantacao + DadosIniciais; o estado do Anvil só é apagado com --do-zero.
endereco_salvo=""
if [[ -s "$ARQUIVO_ENV_VPS" ]]; then
    endereco_salvo="$(sed -n 's/^ENDERECO_REGISTRO_ENERGIA=\(0x[0-9a-fA-F]\{40\}\)$/\1/p' "$ARQUIVO_ENV_VPS")"
fi
decisao="$(docker compose exec -T anvil sh -s -- "$endereco_salvo" "$DO_ZERO" < docker/scripts/vps-decidir.sh)"
echo "==> Estado do RegistroEnergia: $decisao"

if [[ "$decisao" == "manter" ]]; then
    ENDERECO_REGISTRO_ENERGIA="$endereco_salvo"
    echo "==> Contrato válido em $ENDERECO_REGISTRO_ENERGIA; implantação ignorada"
else
    echo "==> Implantacao + DadosIniciais"
    docker compose --profile init run --rm --build contracts-init
    ENDERECO_REGISTRO_ENERGIA="$(sed -n 's/^ENDERECO_REGISTRO_ENERGIA=\(0x[0-9a-fA-F]\{40\}\)$/\1/p' "$ARQUIVO_ENV_VPS")"
    [[ -n "$ENDERECO_REGISTRO_ENERGIA" ]] || { echo "Endereço inválido em $ARQUIVO_ENV_VPS" >&2; exit 1; }
fi
export ENDERECO_REGISTRO_ENERGIA

# O relayer paga o gás das próprias transações. Na chain do Anvil basta definir o saldo (100 ETH de demonstração),
# e só quando está zerado (chain nova ou relayer novo), para não sobrescrever um saldo existente.
saldo="$(docker compose exec -T anvil cast balance "$ENDERECO_RELAYER" --rpc-url http://127.0.0.1:8545 </dev/null)"
if [[ "$saldo" == "0" ]]; then
    echo "==> Saldo de gás do relayer ($ENDERECO_RELAYER)"
    docker compose exec -T anvil cast rpc anvil_setBalance "$ENDERECO_RELAYER" 0x56BC75E2D63100000 --rpc-url http://127.0.0.1:8545 </dev/null >/dev/null
fi

# Com o contrato mantido, os DadosIniciais não rodam de novo e não autorizam um relayer novo. Aqui só avisa: autorizar
# é governança do owner (tela Carteiras do portal), e uma revogação deliberada não pode ser desfeita por um deploy.
# Sem a autorização, a API fica indisponível (/readyz: relayer nao_autorizado).
if [[ "$decisao" == "manter" ]]; then
    autorizado="$(docker compose exec -T anvil cast call "$ENDERECO_REGISTRO_ENERGIA" "operadoresAutorizados(address)(bool)" "$ENDERECO_RELAYER" --rpc-url http://127.0.0.1:8545 </dev/null 2>/dev/null || echo desconhecido)"
    if [[ "$autorizado" != "true" ]]; then
        echo "AVISO: o relayer $ENDERECO_RELAYER não está autorizado como operador no contrato ($autorizado)." >&2
        echo "       Autorize-o pela tela Carteiras do portal (carteira do owner) ou com ./docker/scripts/vps-subir.sh --do-zero (apaga a chain)." >&2
    fi
fi

echo "==> PostgreSQL e migração do banco (job explícito)"
docker compose up -d --wait postgres
docker compose --profile init run --rm --build migrate

echo "==> Build (VITE_ENDERECO_REGISTRO_ENERGIA embutido nos frontends)"
docker compose build client distributor oracle rpc-gateway api

echo "==> Serviços"
# Sem o profile, remove um cloudflared de deploys anteriores (senão ele segue rodando, unhealthy, fora do Compose).
((TUNEL)) || docker compose rm -sf cloudflared
# --remove-orphans: tira contêineres de serviços que não existem mais (o de OTA, em deploys antigos).
docker compose up -d --wait --remove-orphans

# O Compose não recria o caddy quando só o Caddyfile muda; o reload aplica a configuração sem derrubar conexões.
echo "==> Recarregando o Caddyfile"
docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile

docker compose ps
