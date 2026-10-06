#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
csr_path="${1:-}"
device_id="${2:-}"
output_path="${3:-}"
ca_directory="${CLIENT_CA_DIR:-$HOME/.local/share/tcc-client-ca}"
ca_certificate="${CLIENT_CA_CERT_PATH:-$ca_directory/client-ca.crt}"
ca_private_key="${CLIENT_CA_KEY_PATH:-$ca_directory/client-ca.key}"

if [[ -z "$csr_path" || -z "$device_id" || -z "$output_path" ]]; then
    printf 'Usage: %s <csr.pem> <device-id> <client-cert.pem>\n' "$0" >&2
    exit 2
fi
if [[ ! "$device_id" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$ ]]; then
    printf '%s\n' "Invalid device ID" >&2
    exit 2
fi
if [[ ! -r "$csr_path" || ! -r "$ca_certificate" || ! -r "$ca_private_key" ]]; then
    printf '%s\n' "CSR, Client CA certificate, or Client CA private key is unreadable" >&2
    exit 1
fi
if [[ -e "$output_path" ]]; then
    printf '%s\n' "Refusing to overwrite existing client certificate: $output_path" >&2
    exit 1
fi

openssl req -in "$csr_path" -noout -verify >/dev/null
subject="$(openssl req -in "$csr_path" -noout -subject -nameopt RFC2253 | sed 's/^subject=//')"
if [[ "$subject" != "CN=$device_id" ]]; then
    printf '%s\n' "CSR subject CN must match device ID $device_id" >&2
    exit 1
fi
mapfile -t uri_sans < <(openssl req -in "$csr_path" -noout -text | grep -oE 'URI:[^,[:space:]]+' | sed 's/^URI://')
expected_uri="urn:tcc:device:$device_id"
if [[ "${#uri_sans[@]}" -ne 1 || "${uri_sans[0]}" != "$expected_uri" ]]; then
    printf '%s\n' "CSR must contain exactly one URI SAN matching $expected_uri" >&2
    exit 1
fi

extensions_file="$(mktemp)"
trap 'rm -f "$extensions_file"' EXIT
printf 'subjectAltName=URI:%s\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n' "$expected_uri" > "$extensions_file"
openssl x509 -req -in "$csr_path" \
    -CA "$ca_certificate" -CAkey "$ca_private_key" -CAcreateserial \
    -out "$output_path" -days 365 -sha256 -extfile "$extensions_file"
chmod 644 "$output_path"
openssl verify -CAfile "$ca_certificate" "$output_path"
printf 'ESP32 Serial import command (public certificate only): c:%s\n' "$(base64 -w0 "$output_path")"
