#!/usr/bin/env bash
set -euo pipefail

dir_script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir_saida="${CERT_DIR_SAIDA:-$dir_script/../certs}"
san_csv="${CERT_SAN:-IP:127.0.0.1,DNS:localhost}"
nome_comum="${CERT_NOME_COMUM:-TCC Oracle Development Server}"

if ! command -v openssl >/dev/null 2>&1; then
    printf '%s\n' "O OpenSSL é obrigatório" >&2
    exit 1
fi

if [[ -e "$dir_saida/ca.key" || -e "$dir_saida/server.key" || -e "$dir_saida/server.crt" ]]; then
    printf '%s\n' "Já existem certificados em $dir_saida; não vou sobrescrever" >&2
    printf '%s\n' "Mova o diretório ou apague-o de propósito antes de tentar de novo" >&2
    exit 1
fi

mkdir -p "$dir_saida"
arquivo_san="$dir_saida/server-san.cnf"
cat > "$arquivo_san" <<CNF
subjectAltName=$san_csv
basicConstraints=CA:FALSE
keyUsage=digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
CNF

openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$dir_saida/ca.key" \
    -out "$dir_saida/ca.crt" \
    -subj "/CN=TCC Oracle Development CA" \
    -days 825 -sha256 \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:1" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -addext "subjectKeyIdentifier=hash"

openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$dir_saida/server.key" \
    -out "$dir_saida/server.csr" \
    -subj "/CN=$nome_comum"

openssl x509 -req \
    -in "$dir_saida/server.csr" \
    -CA "$dir_saida/ca.crt" \
    -CAkey "$dir_saida/ca.key" \
    -CAcreateserial \
    -out "$dir_saida/server.crt" \
    -days 825 -sha256 \
    -extfile "$arquivo_san"

rm -f "$dir_saida/server.csr" "$dir_saida/ca.srl" "$arquivo_san"
chmod 600 "$dir_saida/ca.key" "$dir_saida/server.key"
printf 'CA de desenvolvimento e certificado do servidor gerados em %s\n' "$dir_saida"
printf 'SAN: %s\n' "$san_csv"
printf 'Nome comum: %s\n' "$nome_comum"
