#!/bin/sh
# Decide se Deploy + Seed são necessários, com base no estado REAL do Anvil (não na existência de arquivos).
# Uso: vps-decide.sh <ENERGY_REGISTRY_ADDRESS salvo ou vazio> [fresh=0|1]   (RPC_URL opcional)
# Saída (stdout, uma linha): "skip" ou "deploy:<motivo>". Nunca altera estado nem apaga nada.
# Executado no container do Anvil (cast disponível): docker compose exec -T anvil sh -s -- <args> < vps-decide.sh
set -eu

address="${1:-}"
fresh="${2:-0}"
RPC_URL="${RPC_URL:-http://127.0.0.1:8545}"

lower() { printf '%s' "$1" | tr 'A-F' 'a-f'; }

if [ "$fresh" = "1" ]; then
    echo "deploy:fresh"
    exit 0
fi
if [ -z "$address" ]; then
    echo "deploy:first-init"
    exit 0
fi
case "$address" in
    0x[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]) ;;
    *) echo "deploy:invalid-address"; exit 0 ;;
esac

expected_owner="$(cast rpc eth_accounts --rpc-url "$RPC_URL" </dev/null | tr -d '[]" \n' | cut -d, -f1)"
if [ -z "$expected_owner" ]; then
    echo "Anvil sem contas desbloqueadas ou inacessível em $RPC_URL" >&2
    exit 1
fi

code="$(cast code "$address" --rpc-url "$RPC_URL" </dev/null)"
if [ "$code" = "0x" ] || [ -z "$code" ]; then
    echo "deploy:no-bytecode"
    exit 0
fi

if ! current_owner="$(cast call "$address" "owner()(address)" --rpc-url "$RPC_URL" </dev/null 2>/dev/null)"; then
    echo "deploy:owner-call-failed"
    exit 0
fi
if [ "$(lower "$current_owner")" != "$(lower "$expected_owner")" ]; then
    echo "deploy:owner-mismatch"
    exit 0
fi

echo "skip"
