# Build com contexto na raiz do repositório (dependências file:../../packages/*).
FROM node:24-alpine AS build
WORKDIR /repo
COPY packages ./packages
WORKDIR /repo/services/oracle
COPY services/oracle/package.json services/oracle/package-lock.json ./
RUN npm ci
COPY services/oracle/tsconfig.json ./
COPY services/oracle/src ./src
COPY services/oracle/test ./test
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /repo
COPY --from=build /repo/packages ./packages
WORKDIR /repo/services/oracle
COPY --from=build /repo/services/oracle/package.json ./
COPY --from=build /repo/services/oracle/node_modules ./node_modules
COPY --from=build /repo/services/oracle/dist ./dist
# openssl: o enrollment verifica o CSR com `openssl req -verify` (enrollment-csr.ts).
RUN apk add --no-cache openssl && mkdir -p data && chown node:node data
USER node
EXPOSE 3001 3002
CMD ["node", "dist/src/server.js"]
