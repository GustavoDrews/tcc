#!/bin/sh
# Decide se Implantacao + DadosIniciais são necessários olhando o estado real do Anvil, não a existência de arquivos.
# Uso: vps-decidir.sh <ENDERECO_REGISTRO_ENERGIA salvo ou vazio> [do-zero=0|1]   (URL_RPC opcional)
# Saída (stdout, uma linha): "manter" ou "implantar:<motivo>". Nunca altera estado nem apaga nada.
# Roda no container do Anvil (tem cast): docker compose exec -T anvil sh -s -- <args> < vps-decidir.sh
set -eu

endereco="${1:-}"
do_zero="${2:-0}"
URL_RPC="${URL_RPC:-http://127.0.0.1:8545}"

minusculo() { printf '%s' "$1" | tr 'A-F' 'a-f'; }

if [ "$do_zero" = "1" ]; then
    echo "implantar:do-zero"
    exit 0
fi
if [ -z "$endereco" ]; then
    echo "implantar:primeira-inicializacao"
    exit 0
fi
case "$endereco" in
    0x[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]) ;;
    *) echo "implantar:endereco-invalido"; exit 0 ;;
esac

owner_esperado="$(cast rpc eth_accounts --rpc-url "$URL_RPC" </dev/null | tr -d '[]" \n' | cut -d, -f1)"
if [ -z "$owner_esperado" ]; then
    echo "Anvil sem contas desbloqueadas ou inacessível em $URL_RPC" >&2
    exit 1
fi

codigo="$(cast code "$endereco" --rpc-url "$URL_RPC" </dev/null)"
if [ "$codigo" = "0x" ] || [ -z "$codigo" ]; then
    echo "implantar:sem-bytecode"
    exit 0
fi

if ! owner_atual="$(cast call "$endereco" "owner()(address)" --rpc-url "$URL_RPC" </dev/null 2>/dev/null)"; then
    echo "implantar:owner-ilegivel"
    exit 0
fi
if [ "$(minusculo "$owner_atual")" != "$(minusculo "$owner_esperado")" ]; then
    echo "implantar:owner-diferente"
    exit 0
fi

# Contrato da v0.27.0 (EnergyRegistry) tem bytecode e o mesmo owner, mas não o getter novo: implanta o RegistroEnergia.
if ! cast call "$endereco" "proximoIdMedidor()(uint256)" --rpc-url "$URL_RPC" </dev/null >/dev/null 2>&1; then
    echo "implantar:abi-antiga"
    exit 0
fi

echo "manter"
