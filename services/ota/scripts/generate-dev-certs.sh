#!/usr/bin/env bash
# Generates the OTA development CA and server certificate in services/ota/certs/.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export CERT_OUTPUT_DIR="${CERT_OUTPUT_DIR:-$script_dir/../certs}"
export CERT_COMMON_NAME="${CERT_COMMON_NAME:-TCC OTA Development Server}"
export CERT_SAN="${CERT_SAN:-IP:127.0.0.1,DNS:localhost}"

exec "$script_dir/../../oracle/scripts/generate-dev-certs.sh"
