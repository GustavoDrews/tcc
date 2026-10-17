ARG FOUNDRY_VERSION=v1.8.5
FROM ghcr.io/foundry-rs/foundry:${FOUNDRY_VERSION}
# Contexto na raiz do repositório; contracts/lib/forge-std precisa estar presente (git submodule).
WORKDIR /app/contracts
COPY contracts/ ./
COPY docker/scripts/deploy-seed.sh /usr/local/bin/deploy-seed.sh
USER root
RUN forge build && chmod -R a+rwX /app/contracts && chmod 755 /usr/local/bin/deploy-seed.sh
ENV HOME=/tmp
ENTRYPOINT ["/usr/local/bin/deploy-seed.sh"]
