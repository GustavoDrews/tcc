ARG VERSAO_FOUNDRY=v1.8.5
FROM ghcr.io/foundry-rs/foundry:${VERSAO_FOUNDRY}
# Contexto na raiz do repositório; contracts/lib/forge-std precisa estar presente (git submodule).
WORKDIR /app/contracts
COPY contracts/ ./
COPY docker/scripts/implantar-contrato.sh /usr/local/bin/implantar-contrato.sh
USER root
RUN forge build && chmod -R a+rwX /app/contracts && chmod 755 /usr/local/bin/implantar-contrato.sh
ENV HOME=/tmp
ENTRYPOINT ["/usr/local/bin/implantar-contrato.sh"]
