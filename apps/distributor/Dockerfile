# Build com contexto na raiz do repositório (dependências file:../../packages/*).
FROM node:24-alpine AS build
ARG VITE_URL_RPC_ANVIL
ARG VITE_ENDERECO_REGISTRO_ENERGIA
ENV VITE_URL_RPC_ANVIL=$VITE_URL_RPC_ANVIL \
    VITE_ENDERECO_REGISTRO_ENERGIA=$VITE_ENDERECO_REGISTRO_ENERGIA
WORKDIR /repo
COPY packages ./packages
WORKDIR /repo/apps/distributor
COPY apps/distributor/package.json apps/distributor/package-lock.json ./
RUN npm ci
COPY apps/distributor/ ./
RUN test -n "$VITE_ENDERECO_REGISTRO_ENERGIA" || { echo "VITE_ENDERECO_REGISTRO_ENERGIA vazio: use ./docker/scripts/subir.sh" >&2; exit 1; }
RUN npm run build

FROM nginxinc/nginx-unprivileged:stable-alpine
COPY docker/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/distributor/dist /usr/share/nginx/html
EXPOSE 8080
