#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
output_dir="${CERT_OUTPUT_DIR:-$script_dir/../certs}"
san_csv="${CERT_SAN:-IP:127.0.0.1,DNS:localhost}"
common_name="${CERT_COMMON_NAME:-TCC Oracle Development Server}"

if ! command -v openssl >/dev/null 2>&1; then
    printf '%s\n' "OpenSSL is required" >&2
    exit 1
fi

if [[ -e "$output_dir/ca.key" || -e "$output_dir/server.key" || -e "$output_dir/server.crt" ]]; then
    printf '%s\n' "Refusing to overwrite existing certificates in $output_dir" >&2
    printf '%s\n' "Move the directory or remove it deliberately before retrying" >&2
    exit 1
fi

mkdir -p "$output_dir"
san_file="$output_dir/server-san.cnf"
cat > "$san_file" <<EOF
subjectAltName=$san_csv
basicConstraints=CA:FALSE
keyUsage=digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
EOF

openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$output_dir/ca.key" \
    -out "$output_dir/ca.crt" \
    -subj "/CN=TCC Oracle Development CA" \
    -days 825 -sha256 \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:1" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -addext "subjectKeyIdentifier=hash"

openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$output_dir/server.key" \
    -out "$output_dir/server.csr" \
    -subj "/CN=$common_name"

openssl x509 -req \
    -in "$output_dir/server.csr" \
    -CA "$output_dir/ca.crt" \
    -CAkey "$output_dir/ca.key" \
    -CAcreateserial \
    -out "$output_dir/server.crt" \
    -days 825 -sha256 \
    -extfile "$san_file"

rm -f "$output_dir/server.csr" "$output_dir/ca.srl" "$san_file"
chmod 600 "$output_dir/ca.key" "$output_dir/server.key"
printf 'Generated development CA and server certificate in %s\n' "$output_dir"
printf 'SAN: %s\n' "$san_csv"
printf 'Common Name: %s\n' "$common_name"
