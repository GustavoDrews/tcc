#!/usr/bin/env bash
set -euo pipefail

caminho_csr="${1:-}"
id_dispositivo="${2:-}"
caminho_saida="${3:-}"
dir_ca="${CA_CLIENTE_DIR:-$HOME/.local/share/tcc-client-ca}"
certificado_ca="${CA_CLIENTE_CAMINHO_CERT:-$dir_ca/client-ca.crt}"
chave_privada_ca="${CA_CLIENTE_CAMINHO_CHAVE:-$dir_ca/client-ca.key}"

if [[ -z "$caminho_csr" || -z "$id_dispositivo" || -z "$caminho_saida" ]]; then
    printf 'Uso: %s <csr.pem> <id-dispositivo> <cert-cliente.pem>\n' "$0" >&2
    exit 2
fi
if [[ ! "$id_dispositivo" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$ ]]; then
    printf '%s\n' "ID de dispositivo inválido" >&2
    exit 2
fi
if [[ ! -r "$caminho_csr" || ! -r "$certificado_ca" || ! -r "$chave_privada_ca" ]]; then
    printf '%s\n' "Não consegui ler o CSR, o certificado ou a chave privada da CA de cliente" >&2
    exit 1
fi
if [[ -e "$caminho_saida" ]]; then
    printf '%s\n' "Já existe um certificado de cliente em $caminho_saida; não vou sobrescrever" >&2
    exit 1
fi

openssl req -in "$caminho_csr" -noout -verify >/dev/null
sujeito="$(openssl req -in "$caminho_csr" -noout -subject -nameopt RFC2253 | sed 's/^subject=//')"
if [[ "$sujeito" != "CN=$id_dispositivo" ]]; then
    printf '%s\n' "O CN do CSR precisa ser o ID do dispositivo $id_dispositivo" >&2
    exit 1
fi
mapfile -t sans_uri < <(openssl req -in "$caminho_csr" -noout -text | grep -oE 'URI:[^,[:space:]]+' | sed 's/^URI://')
uri_esperado="urn:tcc:dispositivo:$id_dispositivo"
if [[ "${#sans_uri[@]}" -ne 1 || "${sans_uri[0]}" != "$uri_esperado" ]]; then
    printf '%s\n' "O CSR precisa ter um único URI SAN igual a $uri_esperado" >&2
    exit 1
fi

arquivo_extensoes="$(mktemp)"
trap 'rm -f "$arquivo_extensoes"' EXIT
printf 'subjectAltName=URI:%s\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n' "$uri_esperado" > "$arquivo_extensoes"
openssl x509 -req -in "$caminho_csr" \
    -CA "$certificado_ca" -CAkey "$chave_privada_ca" -CAcreateserial \
    -out "$caminho_saida" -days 365 -sha256 -extfile "$arquivo_extensoes"
chmod 644 "$caminho_saida"
openssl verify -CAfile "$certificado_ca" "$caminho_saida"
printf 'Comando para importar no Serial do ESP32 (só o certificado público): c:%s\n' "$(base64 -w0 "$caminho_saida")"
