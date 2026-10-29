#!/usr/bin/env bash
# Sobe (ou atualiza) o ambiente de VPS. Idempotente: preserva o estado do Anvil e o contrato já implantado.
#   ./docker/scripts/vps-up.sh            # sobe/atualiza mantendo estado
#   ./docker/scripts/vps-up.sh --fresh    # apaga estado do Anvil e reimplanta (pede confirmação)
# Nunca imprime valores de segredos.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

export COMPOSE_FILE="compose.yaml:compose.vps.yaml"
VPS_ENV=".docker/vps.env"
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

mkdir -p .docker
export HOST_UID="$(id -u)" HOST_GID="$(id -g)"

if ((FRESH)); then
    read -r -p "Isto APAGA o estado do Anvil e reimplanta o contrato. Digite 'apagar' para confirmar: " answer
    [[ "$answer" == "apagar" ]] || { echo "Cancelado." >&2; exit 1; }
    docker compose down --remove-orphans
    docker volume rm tcc_anvil-state 2>/dev/null || true
    rm -f "$VPS_ENV"
fi

echo "==> Anvil (persistente)"
docker compose up -d --wait anvil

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

echo "==> Build (VITE_ENERGY_REGISTRY_ADDRESS embutido nos frontends)"
docker compose build client distributor oracle rpc-gateway

echo "==> Serviços"
# Sem o profile, remove um cloudflared de deploys anteriores (senão ele segue rodando, unhealthy, fora do Compose).
((TUNNEL)) || docker compose rm -sf cloudflared
# --remove-orphans: remove, em deploys antigos, o contêiner do serviço OTA que não existe mais.
docker compose up -d --wait --remove-orphans

# O Compose não recria o caddy quando só o Caddyfile muda; recarregar aplica a configuração sem derrubar conexões.
echo "==> Recarregando o Caddyfile"
docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile

docker compose ps
