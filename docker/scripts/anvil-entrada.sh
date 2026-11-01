#!/bin/sh
# Entrada do Anvil. O mnemônico (opcional) vem só do ambiente do container, nunca dos argumentos do compose.
set -eu

if [ -n "${ANVIL_MNEMONICO:-}" ]; then
    set -- "$@" --mnemonic "$ANVIL_MNEMONICO"
fi
exec anvil "$@"
