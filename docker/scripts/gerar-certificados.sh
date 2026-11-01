#!/bin/bash
# Roda no container certs-init e gera certificados só de desenvolvimento.
# Idempotente: não regenera se os volumes já tiverem material. Para regenerar: docker compose down -v.
set -euo pipefail

DIR_ORACLE=/certs/oracle
DIR_CA_CLIENTE=/certs/client-ca
SCRIPTS=/scripts
UID_EXECUCAO="${UID_EXECUCAO:-1000}"

SAN_ORACLE="${CERT_SAN_ORACLE:-DNS:localhost,DNS:oracle,IP:127.0.0.1}"

# O certificado existente tem todos os SANs pedidos?
tem_sans() {
    local cert="$1" lista="$2" presentes item
    presentes="$(openssl x509 -in "$cert" -noout -ext subjectAltName | tr -d ' ')"
    IFS=',' read -ra itens <<< "$lista"
    for item in "${itens[@]}"; do
        item="${item/IP:/IPAddress:}"
        [[ "$presentes" == *"$item"* ]] || return 1
    done
}

if [[ -f "$DIR_ORACLE/server.crt" && -f "$DIR_ORACLE/client-ca.crt" ]]; then
    if tem_sans "$DIR_ORACLE/server.crt" "$SAN_ORACLE"; then
        echo "[certs-init] Certificados já existem com os SANs esperados; nada a fazer"
        exit 0
    fi
    echo "[certs-init] Certificados existentes não correspondem aos SANs configurados." >&2
    echo "[certs-init] Remova os volumes de certificados deliberadamente (docker compose down -v) e tente de novo." >&2
    exit 1
fi

temporario="$(mktemp -d)"
trap 'rm -rf "$temporario"' EXIT

# A CA do servidor (ca.key) fica só no diretório temporário; os volumes recebem só o necessário.
CERT_DIR_SAIDA="$temporario/oracle" CERT_SAN="$SAN_ORACLE" \
    CERT_NOME_COMUM="TCC Oracle Development Server" "$SCRIPTS/oracle/gerar-certs-dev.sh"

# A chave privada da CA de clientes fica em volume próprio, nunca montado no Oracle.
CA_CLIENTE_DIR_SAIDA="$DIR_CA_CLIENTE" "$SCRIPTS/oracle/gerar-ca-cliente.sh"

mkdir -p "$DIR_ORACLE"
install -m 644 "$temporario/oracle/ca.crt" "$DIR_ORACLE/ca.crt"
install -m 644 "$temporario/oracle/server.crt" "$DIR_ORACLE/server.crt"
install -m 600 "$temporario/oracle/server.key" "$DIR_ORACLE/server.key"
install -m 644 "$DIR_CA_CLIENTE/client-ca.crt" "$DIR_ORACLE/client-ca.crt"

chown -R "$UID_EXECUCAO:$UID_EXECUCAO" "$DIR_ORACLE"
echo "[certs-init] Certificados de desenvolvimento gerados"
