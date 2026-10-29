#!/bin/bash
# Executado dentro do container certs-init. Gera certificados exclusivamente de desenvolvimento.
# Idempotente: não regenera se os volumes já tiverem material. Para regenerar: docker compose down -v.
set -euo pipefail

ORACLE_DIR=/certs/oracle
CLIENT_CA_DIR=/certs/client-ca
SCRIPTS=/scripts
RUNTIME_UID="${RUNTIME_UID:-1000}"

SAN_ORACLE="${CERT_SAN_ORACLE:-DNS:localhost,DNS:oracle,IP:127.0.0.1}"

# Confere se o certificado existente contém todos os SANs pedidos.
cert_has_sans() {
    local cert="$1" csv="$2" present entry
    present="$(openssl x509 -in "$cert" -noout -ext subjectAltName | tr -d ' ')"
    IFS=',' read -ra entries <<< "$csv"
    for entry in "${entries[@]}"; do
        entry="${entry/IP:/IPAddress:}"
        [[ "$present" == *"$entry"* ]] || return 1
    done
}

if [[ -f "$ORACLE_DIR/server.crt" && -f "$ORACLE_DIR/client-ca.crt" ]]; then
    if cert_has_sans "$ORACLE_DIR/server.crt" "$SAN_ORACLE"; then
        echo "[certs-init] Certificados já existem com os SANs esperados; nada a fazer"
        exit 0
    fi
    echo "[certs-init] Certificados existentes não correspondem aos SANs configurados." >&2
    echo "[certs-init] Remova os volumes de certificados deliberadamente (docker compose down -v) e tente de novo." >&2
    exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# A CA do servidor (ca.key) fica só no diretório temporário; os volumes recebem apenas o necessário.
CERT_OUTPUT_DIR="$work/oracle" CERT_SAN="$SAN_ORACLE" \
    CERT_COMMON_NAME="TCC Oracle Development Server" "$SCRIPTS/oracle/generate-dev-certs.sh"

# A chave privada da Client CA fica em volume próprio, nunca montado no Oracle.
CLIENT_CA_OUTPUT_DIR="$CLIENT_CA_DIR" "$SCRIPTS/oracle/generate-client-ca.sh"

mkdir -p "$ORACLE_DIR"
install -m 644 "$work/oracle/ca.crt" "$ORACLE_DIR/ca.crt"
install -m 644 "$work/oracle/server.crt" "$ORACLE_DIR/server.crt"
install -m 600 "$work/oracle/server.key" "$ORACLE_DIR/server.key"
install -m 644 "$CLIENT_CA_DIR/client-ca.crt" "$ORACLE_DIR/client-ca.crt"

chown -R "$RUNTIME_UID:$RUNTIME_UID" "$ORACLE_DIR"
echo "[certs-init] Certificados de desenvolvimento gerados"
