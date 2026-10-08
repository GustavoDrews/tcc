# Build com contexto na raiz do repositório (dependências file:../../packages/*).
FROM node:24-alpine AS build
ARG VITE_ANVIL_RPC_URL
ARG VITE_ENERGY_REGISTRY_ADDRESS
ENV VITE_ANVIL_RPC_URL=$VITE_ANVIL_RPC_URL \
    VITE_ENERGY_REGISTRY_ADDRESS=$VITE_ENERGY_REGISTRY_ADDRESS
WORKDIR /repo
COPY packages ./packages
WORKDIR /repo/apps/client
COPY apps/client/package.json apps/client/package-lock.json ./
RUN npm ci
COPY apps/client/ ./
RUN test -n "$VITE_ENERGY_REGISTRY_ADDRESS" || { echo "VITE_ENERGY_REGISTRY_ADDRESS vazio: use ./docker/scripts/up.sh" >&2; exit 1; }
RUN npm run build

FROM nginxinc/nginx-unprivileged:stable-alpine
COPY docker/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/client/dist /usr/share/nginx/html
EXPOSE 8080
