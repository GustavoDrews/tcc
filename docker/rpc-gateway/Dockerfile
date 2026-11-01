FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY docker/rpc-gateway/package.json docker/rpc-gateway/servidor.js ./
USER node
EXPOSE 8080
CMD ["node", "servidor.js"]
