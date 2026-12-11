FROM node:24.13.0-alpine
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY apps/api/package.json apps/api/

RUN npm ci --workspace=@freshbridge/config --workspace=@freshbridge/contracts --workspace=@freshbridge/api --include-workspace-root

COPY packages/config packages/config
COPY packages/contracts packages/contracts
COPY apps/api apps/api

RUN npm run build --workspace=@freshbridge/config \
 && npm run build --workspace=@freshbridge/contracts \
 && npm run build --workspace=@freshbridge/api

ENV NODE_ENV=production
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health/live || exit 1

CMD ["node", "apps/api/dist/server.js"]
