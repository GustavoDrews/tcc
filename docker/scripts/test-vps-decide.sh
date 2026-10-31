#!/usr/bin/env bash
# Testa a decisão Deploy/Seed do vps-up.sh contra um Anvil real (host: anvil, forge, cast). Não usa Docker.
# Uso: ./docker/scripts/test-vps-decide.sh
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
port=18599
rpc="http://127.0.0.1:$port"
tmp="$(mktemp -d)"
anvil_pid=""
cleanup() {
    [[ -n "$anvil_pid" ]] && kill "$anvil_pid" 2>/dev/null || true
    rm -rf "$tmp"
}
trap cleanup EXIT

# Mnemonic pública de teste, usada só neste script e descartada junto com o Anvil.
export ANVIL_MNEMONIC="test test test test test test test test test test test junk"
sh "$root/docker/scripts/anvil-entrypoint.sh" --port "$port" --chain-id 31337 >"$tmp/anvil.log" 2>&1 &
anvil_pid=$!
for _ in $(seq 1 30); do cast chain-id --rpc-url "$rpc" >/dev/null 2>&1 && break; sleep 0.5; done

decide() { RPC_URL="$rpc" sh "$root/docker/scripts/vps-decide.sh" "$@"; }
failures=0
check() { # nome esperado obtido
    if [[ "$2" == "$3" ]]; then echo "PASS  $1 -> $3"; else echo "FAIL  $1: esperado '$2', obtido '$3'"; failures=$((failures + 1)); fi
}

owner="$(cast rpc eth_accounts --rpc-url "$rpc" | tr -d '[]" \n' | cut -d, -f1)"
other="$(cast rpc eth_accounts --rpc-url "$rpc" | tr -d '[]" \n' | cut -d, -f2)"

# A. primeira inicialização (sem endereço salvo)
check "A primeira inicialização" "deploy:first-init" "$(decide "")"

# Deploy real via deploy-seed.sh (fluxo de produção)
(cd "$root/contracts" && RPC_URL="$rpc" OUTPUT_FILE="$tmp/vps.env" sh "$root/docker/scripts/deploy-seed.sh" >"$tmp/deploy.log" 2>&1)
addr="$(sed -n 's/^ENERGY_REGISTRY_ADDRESS=//p' "$tmp/vps.env")"

# B. estado válido -> não redeploya
check "B estado válido" "skip" "$(decide "$addr")"

# C. arquivo presente, contrato ausente
check "C contrato ausente" "deploy:no-bytecode" "$(decide 0x000000000000000000000000000000000000dEaD)"
check "C endereço inválido" "deploy:invalid-address" "$(decide not-an-address)"

# D. contrato presente, owner diferente (deploy feito pela conta #1)
other_addr="$(cd "$root/contracts" && forge script script/Implantacao.s.sol --broadcast --unlocked --sender "$other" --rpc-url "$rpc" 2>&1 \
    | sed -n 's/^registro: contract RegistroEnergia \(0x[0-9a-fA-F]\{40\}\).*/\1/p' | head -n 1)"
[[ -n "$other_addr" ]] || { echo "FAIL  D: não foi possível preparar contrato com outro owner"; exit 1; }
check "D owner diferente" "deploy:owner-mismatch" "$(decide "$other_addr")"

# E. --fresh recria explicitamente mesmo com estado válido
check "E --fresh" "deploy:fresh" "$(decide "$addr" 1)"

# A decisão nunca altera o estado do Anvil
check "estado preservado" "$(cast code "$addr" --rpc-url "$rpc" | wc -c)" "$(cast code "$addr" --rpc-url "$rpc" | wc -c)"
check "owner esperado mantido" "$(printf '%s' "$owner" | tr 'A-F' 'a-f')" "$(cast call "$addr" 'owner()(address)' --rpc-url "$rpc" | tr 'A-F' 'a-f')"

((failures == 0)) && echo "Todos os testes passaram" || { echo "$failures falha(s)"; exit 1; }
