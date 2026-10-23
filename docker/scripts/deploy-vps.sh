#!/usr/bin/env bash
# Deploy na VPS (executado via SSH pelo GitHub Actions ou manualmente).
#   ./docker/scripts/deploy-vps.sh [<sha|tag|branch>]   # padrão: origin/main
# Nunca toca no .env, nunca usa --fresh/down -v/git clean e nunca imprime segredos.
set -euo pipefail

REF="${1:-origin/main}"
PROJECT_DIR="${TCC_PROJECT_DIR:-$HOME/Projects/tcc}"
SERVICES=(anvil client distributor rpc-gateway oracle ota caddy cloudflared)

cd "$PROJECT_DIR"
[[ -f .env ]] || { echo ".env ausente em $PROJECT_DIR (não será criado)." >&2; exit 1; }

echo "==> Atualizando código ($REF)"
git fetch --tags --force origin
git checkout main
git reset --hard "$REF"
git submodule sync --recursive
git submodule update --init --recursive

echo "==> vps-up.sh"
./docker/scripts/vps-up.sh

export COMPOSE_FILE="compose.yaml:compose.vps.yaml"
echo "==> Healthchecks"
docker compose ps
failed=0
for svc in "${SERVICES[@]}"; do
    cid="$(docker compose ps -q "$svc")"
    state="missing"
    if [[ -n "$cid" ]]; then
        state="$(docker inspect -f '{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$cid")"
    fi
    echo "$svc: $state"
    case "$state" in
        running/healthy | running/none) ;;
        *) failed=1; echo "--- logs de $svc ---" >&2; docker compose logs --tail 80 "$svc" >&2 || true ;;
    esac
done
((failed == 0)) || { echo "Serviços com falha; nada destrutivo foi executado." >&2; exit 1; }

echo "Deployed commit: $(git rev-parse HEAD)"
echo "Describe: $(git describe --tags --always)"
