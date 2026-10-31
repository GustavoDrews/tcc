#!/usr/bin/env bash
# Sobe o ambiente local completo a partir de um estado limpo.
# Sequência: Anvil + PostgreSQL -> certs -> Deploy+Seed -> migração do banco -> build dos serviços -> serviços.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

LOCAL_ENV=".docker/local.env"
API_ENV=".docker/api.env"
RELAYER_KEY_FILE=".docker/api/relayer.key"
FOUNDRY_IMAGE="ghcr.io/foundry-rs/foundry:${FOUNDRY_VERSION:-v1.8.5}"

if [[ ! -f .env ]]; then
    echo "Arquivo .env ausente. Execute: cp .env.example .env  (e preencha ORACLE_PRIVATE_KEY)" >&2
    exit 1
fi

# Portal autenticado (API + PostgreSQL): overlay só local. A VPS usa compose.yaml:compose.vps.yaml, sem API.
export COMPOSE_FILE="compose.yaml:compose.api.yaml"

mkdir -p .docker/api
rm -f "$LOCAL_ENV"
export HOST_UID="$(id -u)" HOST_GID="$(id -g)"

# Senhas do banco, geradas uma vez e guardadas só em .docker/ (ignorado pelo git). O volume do PostgreSQL guarda os papéis
# criados com elas: se apagar este arquivo, apague também o volume (docker volume rm tcc_postgres-data).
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

# Conta operacional (relayer) de DESENVOLVIMENTO: a conta #4 do Anvil padrão (mnemonic pública, sem valor real).
# O Seed a autoriza como operador do contrato; o owner (conta #0) nunca é entregue à API.
if [[ ! -s "$RELAYER_KEY_FILE" ]]; then
    (umask 077; docker run --rm --entrypoint cast "$FOUNDRY_IMAGE" wallet private-key \
        --mnemonic "test test test test test test test test test test test junk" --mnemonic-index 4 | tr -d '\n' > "$RELAYER_KEY_FILE")
fi
RELAYER_ADDRESS="$(docker run --rm --entrypoint cast "$FOUNDRY_IMAGE" wallet address --private-key "$(cat "$RELAYER_KEY_FILE")")"
export RELAYER_ADDRESS

echo "==> Reiniciando ambiente (Anvil começa limpo; volumes de certificados e do PostgreSQL são preservados)"
docker compose down --remove-orphans

echo "==> Anvil e PostgreSQL"
docker compose up -d --wait anvil postgres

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

echo "==> Migração do banco (job explícito: a API nunca migra ao subir)"
docker compose --profile init run --rm --build migrate

echo "==> Build dos serviços (VITE_ENERGY_REGISTRY_ADDRESS embutido no build dos frontends)"
docker compose build client distributor oracle api

echo "==> Serviços"
docker compose up -d --wait

docker compose ps

cat <<MSG

Portal da distribuidora: http://127.0.0.1:5174 (entra com usuário e senha, sem carteira).
Primeiro acesso (cria o administrador; a senha é pedida no terminal, nunca em argumento):
  COMPOSE_FILE=compose.yaml:compose.api.yaml docker compose run --rm api python -m tcc_api.cli criar-administrador --usuario <usuario>
Operador autorizado no contrato (relayer de desenvolvimento): $RELAYER_ADDRESS
MSG
