FROM node:24.13.0-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/mcp/package.json apps/mcp/

RUN npm ci --workspace=@freshbridge/contracts --workspace=@freshbridge/mcp --include-workspace-root

COPY packages/contracts packages/contracts
COPY apps/mcp apps/mcp

RUN npm run build --workspace=@freshbridge/contracts \
 && npm run build --workspace=@freshbridge/mcp

FROM node:24.13.0-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/mcp/package.json apps/mcp/

RUN npm ci --omit=dev --workspace=@freshbridge/contracts --workspace=@freshbridge/mcp --include-workspace-root \
 && npm cache clean --force

COPY --from=builder /app/packages/contracts/dist packages/contracts/dist
COPY --from=builder /app/apps/mcp/dist apps/mcp/dist

USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/health/live || exit 1

CMD ["node", "apps/mcp/dist/server.js"]
