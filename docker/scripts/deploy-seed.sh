#!/bin/sh
# Executado dentro do container contracts-init: Deploy.s.sol -> Seed.s.sol -> grava o endereço real.
set -eu

RPC_URL="${RPC_URL:-http://anvil:8545}"
OUTPUT_FILE="${OUTPUT_FILE:-/out/local.env}"

sender="$(cast rpc eth_accounts --rpc-url "$RPC_URL" | tr -d '[]" \n' | cut -d, -f1)"
if [ -z "$sender" ]; then
    echo "[contracts-init] Anvil não retornou contas desbloqueadas" >&2
    exit 1
fi

echo "[contracts-init] Deploy.s.sol (owner: $sender)"
deploy_output="$(forge script script/Deploy.s.sol --broadcast --unlocked --sender "$sender" --rpc-url "$RPC_URL" 2>&1)" || {
    printf '%s\n' "$deploy_output" >&2
    exit 1
}
address="$(printf '%s\n' "$deploy_output" | sed -n 's/^registry: contract EnergyRegistry \(0x[0-9a-fA-F]\{40\}\).*/\1/p' | head -n 1)"
if [ -z "$address" ]; then
    printf '%s\n' "$deploy_output" >&2
    echo "[contracts-init] Não foi possível descobrir o endereço do EnergyRegistry" >&2
    exit 1
fi
echo "[contracts-init] EnergyRegistry: $address"

echo "[contracts-init] Seed.s.sol"
ENERGY_REGISTRY_ADDRESS="$address" forge script script/Seed.s.sol --broadcast --unlocked --sender "$sender" --rpc-url "$RPC_URL"

printf 'ENERGY_REGISTRY_ADDRESS=%s\n' "$address" > "$OUTPUT_FILE"
echo "[contracts-init] Endereço gravado em $OUTPUT_FILE"
