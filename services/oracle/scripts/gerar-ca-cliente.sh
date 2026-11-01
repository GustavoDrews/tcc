#!/usr/bin/env bash
set -euo pipefail

dir_saida="${CA_CLIENTE_DIR_SAIDA:-$HOME/.local/share/tcc-client-ca}"
certificado="$dir_saida/client-ca.crt"
chave_privada="$dir_saida/client-ca.key"

if ! command -v openssl >/dev/null 2>&1; then
    printf '%s\n' "O OpenSSL é obrigatório" >&2
    exit 1
fi
if [[ -e "$certificado" || -e "$chave_privada" ]]; then
    printf '%s\n' "Já existe material da CA de cliente em $dir_saida; não vou sobrescrever" >&2
    exit 1
fi

mkdir -p "$dir_saida"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$chave_privada" \
    -out "$certificado" \
    -subj "/CN=TCC ESP32 Client CA" \
    -days 3650 -sha256 \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -addext "subjectKeyIdentifier=hash"
chmod 600 "$chave_privada"
chmod 644 "$certificado"
printf 'Certificado da CA de cliente: %s\n' "$certificado"
printf 'A chave privada da CA de cliente fica nesta estação administrativa.\n'
