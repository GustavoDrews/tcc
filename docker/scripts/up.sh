#!/usr/bin/env bash
# Sobe o ambiente local completo a partir de um estado limpo.
# Sequência: Anvil -> certs -> Deploy+Seed -> captura do endereço -> build dos frontends -> serviços.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

LOCAL_ENV=".docker/local.env"

if [[ ! -f .env ]]; then
    echo "Arquivo .env ausente. Execute: cp .env.example .env  (e preencha ORACLE_PRIVATE_KEY)" >&2
    exit 1
fi

mkdir -p .docker services/ota/firmware
rm -f "$LOCAL_ENV"
export HOST_UID="$(id -u)" HOST_GID="$(id -g)"

echo "==> Reiniciando ambiente (Anvil começa limpo; volumes de certificados são preservados)"
docker compose down --remove-orphans

echo "==> Anvil"
docker compose up -d --wait anvil

echo "==> Certificados de desenvolvimento"
docker compose run --rm certs-init

echo "==> Deploy + Seed"
docker compose --profile init run --rm --build contracts-init

if [[ ! -s "$LOCAL_ENV" ]]; then
    echo "contracts-init não gerou $LOCAL_ENV" >&2
    exit 1
fi
ENERGY_REGISTRY_ADDRESS="$(sed -n 's/^ENERGY_REGISTRY_ADDRESS=\(0x[0-9a-fA-F]\{40\}\)$/\1/p' "$LOCAL_ENV")"
if [[ -z "$ENERGY_REGISTRY_ADDRESS" ]]; then
    echo "Endereço inválido em $LOCAL_ENV" >&2
    exit 1
fi
export ENERGY_REGISTRY_ADDRESS
echo "EnergyRegistry: $ENERGY_REGISTRY_ADDRESS"

echo "==> Build dos frontends (VITE_ENERGY_REGISTRY_ADDRESS embutido no build)"
docker compose build client distributor oracle ota

echo "==> Serviços"
docker compose up -d --wait

docker compose ps
