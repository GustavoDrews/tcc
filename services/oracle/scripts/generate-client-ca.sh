#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
output_dir="${CLIENT_CA_OUTPUT_DIR:-$HOME/.local/share/tcc-client-ca}"
certificate="$output_dir/client-ca.crt"
private_key="$output_dir/client-ca.key"

if ! command -v openssl >/dev/null 2>&1; then
    printf '%s\n' "OpenSSL is required" >&2
    exit 1
fi
if [[ -e "$certificate" || -e "$private_key" ]]; then
    printf '%s\n' "Refusing to overwrite existing Client CA material in $output_dir" >&2
    exit 1
fi

mkdir -p "$output_dir"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$private_key" \
    -out "$certificate" \
    -subj "/CN=TCC ESP32 Client CA" \
    -days 3650 -sha256 \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -addext "subjectKeyIdentifier=hash"
chmod 600 "$private_key"
chmod 644 "$certificate"
printf 'Client CA certificate: %s\n' "$certificate"
printf 'Client CA private key stays on this administrative workstation.\n'
