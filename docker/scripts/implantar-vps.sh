#!/usr/bin/env bash
# Deploy na VPS (pelo GitHub Actions via SSH ou à mão).
#   ./docker/scripts/implantar-vps.sh [<sha|tag|branch>]   # padrão: origin/main
# Nunca toca no .env, nunca usa --do-zero, down -v nem git clean, e nunca imprime segredo.
set -euo pipefail

REF="${1:-origin/main}"
DIR_PROJETO="${TCC_DIR_PROJETO:-$HOME/Projects/tcc}"
SERVICOS=(anvil client distributor rpc-gateway oracle postgres api caddy)

cd "$DIR_PROJETO"
[[ -f .env ]] || { echo ".env ausente em $DIR_PROJETO (não será criado)." >&2; exit 1; }

echo "==> Atualizando o código ($REF)"
git fetch --tags --force origin
git checkout main
git reset --hard "$REF"
git submodule sync --recursive
git submodule update --init --recursive

echo "==> vps-subir.sh"
./docker/scripts/vps-subir.sh

export COMPOSE_FILE="compose.yaml:compose.vps.yaml"
echo "==> Healthchecks"
docker compose ps
falhou=0
for servico in "${SERVICOS[@]}"; do
    cid="$(docker compose ps -q "$servico")"
    estado="ausente"
    if [[ -n "$cid" ]]; then
        estado="$(docker inspect -f '{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$cid")"
    fi
    echo "$servico: $estado"
    case "$estado" in
        running/healthy | running/none) ;;
        *) falhou=1; echo "--- logs de $servico ---" >&2; docker compose logs --tail 80 "$servico" >&2 || true ;;
    esac
done
((falhou == 0)) || { echo "Serviços com falha; nada destrutivo foi executado." >&2; exit 1; }

echo "Commit implantado: $(git rev-parse HEAD)"
echo "Versão: $(git describe --tags --always)"
