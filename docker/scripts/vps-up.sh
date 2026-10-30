#!/usr/bin/env bash
# Sobe (ou atualiza) o ambiente de VPS. Idempotente: preserva o estado do Anvil e o contrato já implantado.
#   ./docker/scripts/vps-up.sh            # sobe/atualiza mantendo estado
#   ./docker/scripts/vps-up.sh --fresh    # apaga estado do Anvil e reimplanta (pede confirmação)
# Nunca imprime valores de segredos.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

export COMPOSE_FILE="compose.yaml:compose.vps.yaml"
VPS_ENV=".docker/vps.env"
API_ENV=".docker/api.env"
RELAYER_KEY_FILE=".docker/api/relayer.key"
FRESH=0
[[ "${1:-}" == "--fresh" ]] && FRESH=1

if [[ ! -f .env ]]; then
    echo "Arquivo .env ausente. Crie-o a partir de .env.example." >&2
    exit 1
fi

# Valida presença (sem imprimir valores) lendo apenas as chaves do .env.
missing=()
for key in ANVIL_MNEMONIC ORACLE_PRIVATE_KEY BROWSER_RPC_URL; do
    if ! grep -Eq "^${key}=.+" .env; then missing+=("$key"); fi
done
if ((${#missing[@]} > 0)); then
    echo "Variáveis obrigatórias ausentes/vazias no .env: ${missing[*]}" >&2
    exit 1
fi
# Tunnel Cloudflare só com COMPOSE_PROFILES=tunnel (no ambiente ou no .env); aí o token passa a ser obrigatório.
TUNNEL=0
if [[ ",${COMPOSE_PROFILES:-$(sed -n 's/^COMPOSE_PROFILES=//p' .env)}," == *,tunnel,* ]]; then TUNNEL=1; fi
if ((TUNNEL)) && ! grep -Eq '^CLOUDFLARE_TUNNEL_TOKEN=.+' .env; then
    echo "COMPOSE_PROFILES inclui tunnel, mas CLOUDFLARE_TUNNEL_TOKEN está vazio no .env." >&2
    exit 1
fi
if grep -Eq '^BROWSER_RPC_URL=http://(127\.0\.0\.1|localhost)' .env; then
    echo "BROWSER_RPC_URL aponta para localhost; na VPS use o hostname público (https://rpc.<domínio>)." >&2
    exit 1
fi

mkdir -p .docker/api
export HOST_UID="$(id -u)" HOST_GID="$(id -g)"

# Senhas do banco, geradas uma vez e guardadas só em .docker/ (ignorado pelo git, 0600). O volume do PostgreSQL guarda
# os papéis criados com elas: se apagar este arquivo, apague também o volume (docker volume rm tcc_postgres-data).
if [[ ! -s "$API_ENV" ]]; then
    random() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
    (
        umask 077
        echo "POSTGRES_PASSWORD=$(random)"
        echo "API_MIGRATOR_PASSWORD=$(random)"
        echo "API_APP_PASSWORD=$(random)"
    ) > "$API_ENV"
fi
set -a
# shellcheck disable=SC1090
source "$API_ENV"
set +a

if ((FRESH)); then
    read -r -p "Isto APAGA o estado do Anvil e reimplanta o contrato. Digite 'apagar' para confirmar: " answer
    [[ "$answer" == "apagar" ]] || { echo "Cancelado." >&2; exit 1; }
    docker compose down --remove-orphans
    docker volume rm tcc_anvil-state 2>/dev/null || true
    rm -f "$VPS_ENV"
fi

echo "==> Anvil (persistente)"
docker compose up -d --wait anvil

# Conta operacional (relayer) da API: chave própria desta VPS, gerada uma vez e guardada só em .docker/api (0400).
# Nunca é a chave do owner (conta #0 do Anvil), que não entra na API. Nunca imprime a chave.
if [[ ! -s "$RELAYER_KEY_FILE" ]]; then
    echo "==> Gerando a chave do relayer (fora do repositório)"
    # --json: saída estável do cast (o texto humano vai para o stderr e muda entre versões).
    generated="$(docker compose exec -T anvil cast wallet new --json 2>/dev/null)"
    relayer_key="$(printf '%s\n' "$generated" | sed -n 's/.*"private_key":"\(0x[0-9a-fA-F]\{64\}\)".*/\1/p' | head -n 1)"
    [[ "$relayer_key" =~ ^0x[0-9a-fA-F]{64}$ ]] || { echo "Não foi possível gerar a chave do relayer." >&2; exit 1; }
    (umask 077; printf '%s' "$relayer_key" > "$RELAYER_KEY_FILE")
    chmod 400 "$RELAYER_KEY_FILE"
    unset generated relayer_key
fi
# A chave entra no container pelo stdin (não aparece em argumentos do host); sai só o endereço, que é público.
RELAYER_ADDRESS="$(docker compose exec -T anvil sh -c 'cast wallet address --private-key "$(cat)"' < "$RELAYER_KEY_FILE")"
[[ "$RELAYER_ADDRESS" =~ ^0x[0-9a-fA-F]{40}$ ]] || { echo "Endereço do relayer inválido." >&2; exit 1; }
export RELAYER_ADDRESS

echo "==> Certificados (hostnames reais)"
docker compose run --rm certs-init

# Decisão baseada no estado real do Anvil: endereço salvo + bytecode + owner() == conta #0.
# Qualquer falha => Deploy + Seed (o estado do Anvil nunca é apagado aqui; só --fresh faz isso).
saved_address=""
if [[ -s "$VPS_ENV" ]]; then
    saved_address="$(sed -n 's/^ENERGY_REGISTRY_ADDRESS=\(0x[0-9a-fA-F]\{40\}\)$/\1/p' "$VPS_ENV")"
fi
decision="$(docker compose exec -T anvil sh -s -- "$saved_address" "$FRESH" < docker/scripts/vps-decide.sh)"
echo "==> Estado do EnergyRegistry: $decision"

if [[ "$decision" == "skip" ]]; then
    ENERGY_REGISTRY_ADDRESS="$saved_address"
    echo "==> Contrato válido em $ENERGY_REGISTRY_ADDRESS; Deploy/Seed ignorados"
else
    echo "==> Deploy + Seed"
    docker compose --profile init run --rm --build contracts-init
    ENERGY_REGISTRY_ADDRESS="$(sed -n 's/^ENERGY_REGISTRY_ADDRESS=\(0x[0-9a-fA-F]\{40\}\)$/\1/p' "$VPS_ENV")"
    [[ -n "$ENERGY_REGISTRY_ADDRESS" ]] || { echo "Endereço inválido em $VPS_ENV" >&2; exit 1; }
fi
export ENERGY_REGISTRY_ADDRESS

# O relayer paga o gás das transações dele. Na chain controlada do Anvil basta definir o saldo (100 ETH de demonstração);
# só quando está zerado (chain nova ou relayer novo), para não sobrescrever um saldo que já existe.
balance="$(docker compose exec -T anvil cast balance "$RELAYER_ADDRESS" --rpc-url http://127.0.0.1:8545 </dev/null)"
if [[ "$balance" == "0" ]]; then
    echo "==> Saldo de gás do relayer ($RELAYER_ADDRESS)"
    docker compose exec -T anvil cast rpc anvil_setBalance "$RELAYER_ADDRESS" 0x56BC75E2D63100000 --rpc-url http://127.0.0.1:8545 </dev/null >/dev/null
fi

# Contrato já implantado: o Seed não roda de novo, então ele não autoriza um relayer novo. Só avisa: a autorização é
# governança do owner (tela Carteiras do portal) e este script não a concede em silêncio (uma revogação deliberada
# não pode ser desfeita por um deploy). Sem ela, a API fica indisponível (/readyz: relayer not_authorized).
if [[ "$decision" == "skip" ]]; then
    authorized="$(docker compose exec -T anvil cast call "$ENERGY_REGISTRY_ADDRESS" "authorizedOperators(address)(bool)" "$RELAYER_ADDRESS" --rpc-url http://127.0.0.1:8545 </dev/null 2>/dev/null || echo unknown)"
    if [[ "$authorized" != "true" ]]; then
        echo "AVISO: o relayer $RELAYER_ADDRESS não está autorizado como operador no contrato ($authorized)." >&2
        echo "       Autorize-o pela tela Carteiras do portal (carteira do owner) ou com: ./docker/scripts/vps-up.sh --fresh (apaga a chain)." >&2
    fi
fi

echo "==> PostgreSQL e migração do banco (job explícito)"
docker compose up -d --wait postgres
docker compose --profile init run --rm --build migrate

echo "==> Build (VITE_ENERGY_REGISTRY_ADDRESS embutido nos frontends)"
docker compose build client distributor oracle rpc-gateway api

echo "==> Serviços"
# Sem o profile, remove um cloudflared de deploys anteriores (senão ele segue rodando, unhealthy, fora do Compose).
((TUNNEL)) || docker compose rm -sf cloudflared
# --remove-orphans: remove, em deploys antigos, o contêiner do serviço OTA que não existe mais.
docker compose up -d --wait --remove-orphans

# O Compose não recria o caddy quando só o Caddyfile muda; recarregar aplica a configuração sem derrubar conexões.
echo "==> Recarregando o Caddyfile"
docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile

docker compose ps
