#!/bin/sh
# Entrypoint do Anvil. A mnemonic (opcional) vem só do ambiente do container, nunca de argumentos do compose.
set -eu

if [ -n "${ANVIL_MNEMONIC:-}" ]; then
    set -- "$@" --mnemonic "$ANVIL_MNEMONIC"
fi
exec anvil "$@"
