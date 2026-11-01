#!/usr/bin/env bash
# Sobe o ambiente local completo a partir de um Anvil limpo.
# Ordem: Anvil + PostgreSQL, certificados, Implantacao + DadosIniciais, migração do banco, build e serviços.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

ARQUIVO_ENV_LOCAL=".docker/local.env"
ARQUIVO_ENV_API=".docker/api.env"
ARQUIVO_CHAVE_RELAYER=".docker/api/relayer.key"
IMAGEM_FOUNDRY="ghcr.io/foundry-rs/foundry:${VERSAO_FOUNDRY:-v1.8.5}"

if [[ ! -f .env ]]; then
    echo "Arquivo .env ausente. Execute: cp .env.example .env  (e preencha ORACLE_CHAVE_PRIVADA)" >&2
    exit 1
fi

# Portal autenticado (API + PostgreSQL) pelo overlay local; a VPS usa compose.yaml:compose.vps.yaml, que já traz a API.
export COMPOSE_FILE="compose.yaml:compose.api.yaml"

mkdir -p .docker/api
rm -f "$ARQUIVO_ENV_LOCAL"
export HOST_UID="$(id -u)" HOST_GID="$(id -g)"

# Senhas do banco: geradas uma vez e guardadas só em .docker/ (fora do git). O volume do PostgreSQL guarda os papéis
# criados com elas: apagar este arquivo exige apagar o volume junto (docker volume rm tcc_postgres-data).
if [[ ! -s "$ARQUIVO_ENV_API" ]]; then
    aleatorio() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
    # O redirecionamento fica dentro do subshell: fora dele, o arquivo nasceria com o umask do shell (0664).
    (
        umask 077
        {
            echo "POSTGRES_PASSWORD=$(aleatorio)"
            echo "API_SENHA_MIGRADOR=$(aleatorio)"
            echo "API_SENHA_APP=$(aleatorio)"
        } > "$ARQUIVO_ENV_API"
    )
fi
# Arquivo da v0.27.0 (API_MIGRATOR_PASSWORD...): sem as chaves novas, o banco local precisa ser recriado.
if ! grep -q '^API_SENHA_MIGRADOR=' "$ARQUIVO_ENV_API"; then
    echo "$ARQUIVO_ENV_API tem as chaves antigas: apague-o junto com o volume (docker volume rm tcc_postgres-data)." >&2
    exit 1
fi
set -a
# shellcheck disable=SC1090
source "$ARQUIVO_ENV_API"
set +a

# Relayer de desenvolvimento: conta #4 do Anvil padrão (mnemônico público, sem valor real). Os DadosIniciais a autorizam
# como operador; o owner (conta #0) nunca vai para a API.
if [[ ! -s "$ARQUIVO_CHAVE_RELAYER" ]]; then
    (umask 077; docker run --rm --entrypoint cast "$IMAGEM_FOUNDRY" wallet private-key \
        --mnemonic "test test test test test test test test test test test junk" --mnemonic-index 4 | tr -d '\n' > "$ARQUIVO_CHAVE_RELAYER")
fi
ENDERECO_RELAYER="$(docker run --rm --entrypoint cast "$IMAGEM_FOUNDRY" wallet address --private-key "$(cat "$ARQUIVO_CHAVE_RELAYER")")"
export ENDERECO_RELAYER

echo "==> Reiniciando o ambiente (Anvil limpo; os volumes de certificados e do PostgreSQL ficam)"
docker compose down --remove-orphans

echo "==> Anvil e PostgreSQL"
docker compose up -d --wait anvil postgres

echo "==> Certificados de desenvolvimento"
docker compose run --rm certs-init

echo "==> Implantacao + DadosIniciais"
docker compose --profile init run --rm --build contracts-init

if [[ ! -s "$ARQUIVO_ENV_LOCAL" ]]; then
    echo "contracts-init não gerou $ARQUIVO_ENV_LOCAL" >&2
    exit 1
fi
ENDERECO_REGISTRO_ENERGIA="$(sed -n 's/^ENDERECO_REGISTRO_ENERGIA=\(0x[0-9a-fA-F]\{40\}\)$/\1/p' "$ARQUIVO_ENV_LOCAL")"
if [[ -z "$ENDERECO_REGISTRO_ENERGIA" ]]; then
    echo "Endereço inválido em $ARQUIVO_ENV_LOCAL" >&2
    exit 1
fi
export ENDERECO_REGISTRO_ENERGIA
echo "RegistroEnergia: $ENDERECO_REGISTRO_ENERGIA"

echo "==> Migração do banco (job explícito: a API nunca migra ao subir)"
docker compose --profile init run --rm --build migrate

echo "==> Build dos serviços (VITE_ENDERECO_REGISTRO_ENERGIA embutido no build dos frontends)"
docker compose build client distributor oracle api

echo "==> Serviços"
docker compose up -d --wait

docker compose ps

cat <<MSG

Portal da distribuidora: http://127.0.0.1:5174 (entra com usuário e senha, sem carteira).
Primeiro acesso (cria o administrador; a senha é pedida no terminal, nunca em argumento):
  COMPOSE_FILE=compose.yaml:compose.api.yaml docker compose run --rm api python -m tcc_api.cli criar-administrador --usuario <usuario>
Operador autorizado no contrato (relayer de desenvolvimento): $ENDERECO_RELAYER
MSG
