#!/bin/sh
# Executado uma única vez pelo entrypoint da imagem postgres, ao criar o cluster (volume vazio).
# Dois papéis sem superusuário: o migrador é dono do esquema; a aplicação só recebe as permissões que a migração concede.
set -eu
: "${API_MIGRATOR_PASSWORD:?Defina API_MIGRATOR_PASSWORD}" "${API_APP_PASSWORD:?Defina API_APP_PASSWORD}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    -v dbname="$POSTGRES_DB" -v migrator_password="$API_MIGRATOR_PASSWORD" -v app_password="$API_APP_PASSWORD" <<'SQL'
CREATE ROLE tcc_migrator LOGIN PASSWORD :'migrator_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE tcc_app LOGIN PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
ALTER DATABASE :"dbname" OWNER TO tcc_migrator;
REVOKE ALL ON DATABASE :"dbname" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"dbname" TO tcc_migrator, tcc_app;
SQL
