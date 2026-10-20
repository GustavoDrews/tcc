#!/usr/bin/env bash
# Gera a CA de desenvolvimento e o certificado de servidor do OTA em services/ota/certs/ (reaproveita o script do Oracle).
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export CERT_OUTPUT_DIR="${CERT_OUTPUT_DIR:-$script_dir/../certs}"
export CERT_COMMON_NAME="${CERT_COMMON_NAME:-TCC OTA Development Server}"
export CERT_SAN="${CERT_SAN:-IP:127.0.0.1,DNS:localhost}"

exec "$script_dir/../../oracle/scripts/generate-dev-certs.sh"
