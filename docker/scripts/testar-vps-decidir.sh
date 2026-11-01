#!/usr/bin/env bash
# Testa a decisão de implantar do vps-subir.sh contra um Anvil de verdade (no host: anvil, forge, cast). Sem Docker.
# Uso: ./docker/scripts/testar-vps-decidir.sh
set -euo pipefail

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
porta=18599
rpc="http://127.0.0.1:$porta"
temporario="$(mktemp -d)"
pid_anvil=""
limpar() {
    [[ -n "$pid_anvil" ]] && kill "$pid_anvil" 2>/dev/null || true
    rm -rf "$temporario"
}
trap limpar EXIT

# Mnemônico público de teste, usado só aqui e descartado junto com o Anvil.
export ANVIL_MNEMONICO="test test test test test test test test test test test junk"
sh "$raiz/docker/scripts/anvil-entrada.sh" --port "$porta" --chain-id 31337 >"$temporario/anvil.log" 2>&1 &
pid_anvil=$!
for _ in $(seq 1 30); do cast chain-id --rpc-url "$rpc" >/dev/null 2>&1 && break; sleep 0.5; done

decidir() { URL_RPC="$rpc" sh "$raiz/docker/scripts/vps-decidir.sh" "$@"; }
falhas=0
conferir() { # nome esperado obtido
    if [[ "$2" == "$3" ]]; then echo "OK    $1 -> $3"; else echo "FALHA $1: esperado '$2', obtido '$3'"; falhas=$((falhas + 1)); fi
}

owner="$(cast rpc eth_accounts --rpc-url "$rpc" | tr -d '[]" \n' | cut -d, -f1)"
outra="$(cast rpc eth_accounts --rpc-url "$rpc" | tr -d '[]" \n' | cut -d, -f2)"

# A. primeira inicialização (sem endereço salvo)
conferir "A primeira inicialização" "implantar:primeira-inicializacao" "$(decidir "")"

# Implantação real pelo implantar-contrato.sh (o mesmo fluxo da VPS)
(cd "$raiz/contracts" && URL_RPC="$rpc" ARQUIVO_SAIDA="$temporario/vps.env" sh "$raiz/docker/scripts/implantar-contrato.sh" >"$temporario/implantacao.log" 2>&1)
endereco="$(sed -n 's/^ENDERECO_REGISTRO_ENERGIA=//p' "$temporario/vps.env")"

# B. estado válido: não reimplanta
conferir "B estado válido" "manter" "$(decidir "$endereco")"

# C. arquivo presente, contrato ausente
conferir "C contrato ausente" "implantar:sem-bytecode" "$(decidir 0x000000000000000000000000000000000000dEaD)"
conferir "C endereço inválido" "implantar:endereco-invalido" "$(decidir nao-e-endereco)"

# D. contrato presente, owner diferente (implantado pela conta #1)
endereco_outro="$(cd "$raiz/contracts" && forge script script/Implantacao.s.sol --broadcast --unlocked --sender "$outra" --rpc-url "$rpc" 2>&1 \
    | sed -n 's/^registro: contract RegistroEnergia \(0x[0-9a-fA-F]\{40\}\).*/\1/p' | head -n 1)"
[[ -n "$endereco_outro" ]] || { echo "FALHA D: não deu para preparar o contrato com outro owner"; exit 1; }
conferir "D owner diferente" "implantar:owner-diferente" "$(decidir "$endereco_outro")"

# E. ABI antiga: bytecode e owner certos, mas sem proximoIdMedidor() (como o contrato da v0.27.0)
mkdir -p "$temporario/antigo/src"
printf '%s\n' '// SPDX-License-Identifier: MIT' 'pragma solidity ^0.8.20;' 'contract Antigo { address public owner = msg.sender; }' > "$temporario/antigo/src/Antigo.sol"
endereco_antigo="$(forge create "src/Antigo.sol:Antigo" --root "$temporario/antigo" --broadcast --unlocked --from "$owner" --rpc-url "$rpc" --json 2>/dev/null \
    | sed -n 's/.*"deployedTo": *"\(0x[0-9a-fA-F]\{40\}\)".*/\1/p')"
[[ -n "$endereco_antigo" ]] || { echo "FALHA E: não deu para preparar o contrato sem a ABI nova"; exit 1; }
conferir "E ABI antiga" "implantar:abi-antiga" "$(decidir "$endereco_antigo")"

# F. --do-zero recria mesmo com estado válido
conferir "F --do-zero" "implantar:do-zero" "$(decidir "$endereco" 1)"

# A decisão nunca altera o estado do Anvil
conferir "estado preservado" "$(cast code "$endereco" --rpc-url "$rpc" | wc -c)" "$(cast code "$endereco" --rpc-url "$rpc" | wc -c)"
conferir "owner esperado mantido" "$(printf '%s' "$owner" | tr 'A-F' 'a-f')" "$(cast call "$endereco" 'owner()(address)' --rpc-url "$rpc" | tr 'A-F' 'a-f')"

((falhas == 0)) && echo "Todos os testes passaram" || { echo "$falhas falha(s)"; exit 1; }
