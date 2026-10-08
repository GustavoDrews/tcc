FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY docker/rpc-gateway/package.json docker/rpc-gateway/server.js ./
USER node
EXPOSE 8080
CMD ["node", "server.js"]
