#!/bin/sh
# Executado dentro do container contracts-init: Implantacao.s.sol -> DadosIniciais.s.sol -> grava o endereço real.
set -eu

RPC_URL="${RPC_URL:-http://anvil:8545}"
OUTPUT_FILE="${OUTPUT_FILE:-/out/local.env}"

sender="$(cast rpc eth_accounts --rpc-url "$RPC_URL" | tr -d '[]" \n' | cut -d, -f1)"
if [ -z "$sender" ]; then
    echo "[contracts-init] Anvil não retornou contas desbloqueadas" >&2
    exit 1
fi

# Se a chave do Oracle foi informada, ela precisa corresponder ao owner (DadosIniciais autoriza o owner como Oracle).
if [ -n "${ORACLE_PRIVATE_KEY:-}" ]; then
    oracle_address="$(cast wallet address --private-key "$ORACLE_PRIVATE_KEY" 2>/dev/null)" || {
        echo "[contracts-init] ORACLE_PRIVATE_KEY inválida" >&2
        exit 1
    }
    owner_lower="$(printf '%s' "$sender" | tr 'A-F' 'a-f')"
    oracle_lower="$(printf '%s' "$oracle_address" | tr 'A-F' 'a-f')"
    if [ "$owner_lower" != "$oracle_lower" ]; then
        echo "[contracts-init] ORACLE_PRIVATE_KEY não corresponde à conta #0 do Anvil ($sender); revise ANVIL_MNEMONIC/ORACLE_PRIVATE_KEY" >&2
        exit 1
    fi
fi

# Clientes do cenário de demonstração vêm das contas #1..#3 deste Anvil (padrão ou da mnemonic).
accounts="$(cast rpc eth_accounts --rpc-url "$RPC_URL" | tr -d '[]" \n')"
ENDERECO_CLIENTE_DEMO_A="$(printf '%s' "$accounts" | cut -d, -f2)"
ENDERECO_CLIENTE_DEMO_B="$(printf '%s' "$accounts" | cut -d, -f3)"
ENDERECO_CLIENTE_DEMO_C="$(printf '%s' "$accounts" | cut -d, -f4)"
export ENDERECO_CLIENTE_DEMO_A ENDERECO_CLIENTE_DEMO_B ENDERECO_CLIENTE_DEMO_C

echo "[contracts-init] Implantacao.s.sol (owner: $sender)"
deploy_output="$(forge script script/Implantacao.s.sol --broadcast --unlocked --sender "$sender" --rpc-url "$RPC_URL" 2>&1)" || {
    printf '%s\n' "$deploy_output" >&2
    exit 1
}
address="$(printf '%s\n' "$deploy_output" | sed -n 's/^registro: contract RegistroEnergia \(0x[0-9a-fA-F]\{40\}\).*/\1/p' | head -n 1)"
if [ -z "$address" ]; then
    printf '%s\n' "$deploy_output" >&2
    echo "[contracts-init] Não foi possível descobrir o endereço do RegistroEnergia" >&2
    exit 1
fi
echo "[contracts-init] RegistroEnergia: $address"

echo "[contracts-init] DadosIniciais.s.sol"
ENDERECO_REGISTRO_ENERGIA="$address" forge script script/DadosIniciais.s.sol --broadcast --slow --unlocked --sender "$sender" --rpc-url "$RPC_URL"

printf 'ENERGY_REGISTRY_ADDRESS=%s\n' "$address" > "$OUTPUT_FILE"
echo "[contracts-init] Endereço gravado em $OUTPUT_FILE"
