#!/bin/bash
# Executado dentro do container certs-init. Gera certificados exclusivamente de desenvolvimento.
# Idempotente: não regenera se os volumes já tiverem material. Para regenerar: docker compose down -v.
set -euo pipefail

ORACLE_DIR=/certs/oracle
OTA_DIR=/certs/ota
CLIENT_CA_DIR=/certs/client-ca
SCRIPTS=/scripts
RUNTIME_UID="${RUNTIME_UID:-1000}"

if [[ -f "$ORACLE_DIR/server.crt" && -f "$ORACLE_DIR/client-ca.crt" && -f "$OTA_DIR/server.crt" ]]; then
    echo "[certs-init] Certificados de desenvolvimento já existem; nada a fazer"
    exit 0
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# A CA do servidor (ca.key) fica só no diretório temporário; os volumes recebem apenas o necessário.
CERT_OUTPUT_DIR="$work/oracle" CERT_SAN="DNS:localhost,DNS:oracle,IP:127.0.0.1" \
    CERT_COMMON_NAME="TCC Oracle Development Server" "$SCRIPTS/oracle/generate-dev-certs.sh"
CERT_OUTPUT_DIR="$work/ota" CERT_SAN="DNS:localhost,DNS:ota,DNS:ota.local,IP:127.0.0.1" \
    CERT_COMMON_NAME="TCC OTA Development Server" "$SCRIPTS/oracle/generate-dev-certs.sh"

# A chave privada da Client CA fica em volume próprio, nunca montado no Oracle.
CLIENT_CA_OUTPUT_DIR="$CLIENT_CA_DIR" "$SCRIPTS/oracle/generate-client-ca.sh"

mkdir -p "$ORACLE_DIR" "$OTA_DIR"
install -m 644 "$work/oracle/ca.crt" "$ORACLE_DIR/ca.crt"
install -m 644 "$work/oracle/server.crt" "$ORACLE_DIR/server.crt"
install -m 600 "$work/oracle/server.key" "$ORACLE_DIR/server.key"
install -m 644 "$CLIENT_CA_DIR/client-ca.crt" "$ORACLE_DIR/client-ca.crt"
install -m 644 "$work/ota/ca.crt" "$OTA_DIR/ca.crt"
install -m 644 "$work/ota/server.crt" "$OTA_DIR/server.crt"
install -m 600 "$work/ota/server.key" "$OTA_DIR/server.key"

chown -R "$RUNTIME_UID:$RUNTIME_UID" "$ORACLE_DIR" "$OTA_DIR"
echo "[certs-init] Certificados de desenvolvimento gerados"
