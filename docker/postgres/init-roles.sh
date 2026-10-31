#!/bin/sh
# Roda uma vez, pelo entrypoint da imagem postgres, quando o cluster é criado (volume vazio).
# Dois papéis sem superusuário: o migrador é dono do esquema; a aplicação só recebe o que a migração concede.
set -eu
: "${API_SENHA_MIGRADOR:?Defina API_SENHA_MIGRADOR}" "${API_SENHA_APP:?Defina API_SENHA_APP}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    -v nome_banco="$POSTGRES_DB" -v senha_migrador="$API_SENHA_MIGRADOR" -v senha_app="$API_SENHA_APP" <<'SQL'
CREATE ROLE tcc_migrador LOGIN PASSWORD :'senha_migrador' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE tcc_app LOGIN PASSWORD :'senha_app' NOSUPERUSER NOCREATEDB NOCREATEROLE;
ALTER DATABASE :"nome_banco" OWNER TO tcc_migrador;
REVOKE ALL ON DATABASE :"nome_banco" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"nome_banco" TO tcc_migrador, tcc_app;
SQL
