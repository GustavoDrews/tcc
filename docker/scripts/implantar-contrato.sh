#!/bin/sh
# Roda no container contracts-init: Implantacao.s.sol, depois DadosIniciais.s.sol, e grava o endereço implantado.
set -eu

URL_RPC="${URL_RPC:-http://anvil:8545}"
ARQUIVO_SAIDA="${ARQUIVO_SAIDA:-/out/local.env}"

remetente="$(cast rpc eth_accounts --rpc-url "$URL_RPC" | tr -d '[]" \n' | cut -d, -f1)"
if [ -z "$remetente" ]; then
    echo "[contracts-init] Anvil não retornou contas desbloqueadas" >&2
    exit 1
fi

# DadosIniciais autoriza o owner como Oracle: se a chave do Oracle veio, ela precisa ser a do owner.
if [ -n "${ORACLE_CHAVE_PRIVADA:-}" ]; then
    endereco_oracle="$(cast wallet address --private-key "$ORACLE_CHAVE_PRIVADA" 2>/dev/null)" || {
        echo "[contracts-init] ORACLE_CHAVE_PRIVADA inválida" >&2
        exit 1
    }
    owner_minusculo="$(printf '%s' "$remetente" | tr 'A-F' 'a-f')"
    oracle_minusculo="$(printf '%s' "$endereco_oracle" | tr 'A-F' 'a-f')"
    if [ "$owner_minusculo" != "$oracle_minusculo" ]; then
        echo "[contracts-init] ORACLE_CHAVE_PRIVADA não é a da conta #0 do Anvil ($remetente); revise ANVIL_MNEMONICO/ORACLE_CHAVE_PRIVADA" >&2
        exit 1
    fi
fi

# Clientes da demonstração: contas #1..#3 deste Anvil (padrão ou do mnemônico).
contas="$(cast rpc eth_accounts --rpc-url "$URL_RPC" | tr -d '[]" \n')"
ENDERECO_CLIENTE_DEMO_A="$(printf '%s' "$contas" | cut -d, -f2)"
ENDERECO_CLIENTE_DEMO_B="$(printf '%s' "$contas" | cut -d, -f3)"
ENDERECO_CLIENTE_DEMO_C="$(printf '%s' "$contas" | cut -d, -f4)"
export ENDERECO_CLIENTE_DEMO_A ENDERECO_CLIENTE_DEMO_B ENDERECO_CLIENTE_DEMO_C

echo "[contracts-init] Implantacao.s.sol (owner: $remetente)"
saida_implantacao="$(forge script script/Implantacao.s.sol --broadcast --unlocked --sender "$remetente" --rpc-url "$URL_RPC" 2>&1)" || {
    printf '%s\n' "$saida_implantacao" >&2
    exit 1
}
endereco="$(printf '%s\n' "$saida_implantacao" | sed -n 's/^registro: contract RegistroEnergia \(0x[0-9a-fA-F]\{40\}\).*/\1/p' | head -n 1)"
if [ -z "$endereco" ]; then
    printf '%s\n' "$saida_implantacao" >&2
    echo "[contracts-init] Não foi possível descobrir o endereço do RegistroEnergia" >&2
    exit 1
fi
echo "[contracts-init] RegistroEnergia: $endereco"

echo "[contracts-init] DadosIniciais.s.sol"
ENDERECO_REGISTRO_ENERGIA="$endereco" forge script script/DadosIniciais.s.sol --broadcast --slow --unlocked --sender "$remetente" --rpc-url "$URL_RPC"

printf 'ENDERECO_REGISTRO_ENERGIA=%s\n' "$endereco" > "$ARQUIVO_SAIDA"
echo "[contracts-init] Endereço gravado em $ARQUIVO_SAIDA"
