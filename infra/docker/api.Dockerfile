# syntax=docker/dockerfile:1
FROM node:24.13.0-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY apps/api/package.json apps/api/

RUN --mount=type=cache,target=/root/.npm,id=phase11api-builder \
    npm ci --workspace=@freshbridge/config --workspace=@freshbridge/contracts --workspace=@freshbridge/api --include-workspace-root

COPY packages/config packages/config
COPY packages/contracts packages/contracts
COPY apps/api apps/api

RUN --mount=type=cache,target=/root/.npm,id=phase11api-clean \
    npm run build --workspace=@freshbridge/config \
 && npm run build --workspace=@freshbridge/contracts \
 && npm run build --workspace=@freshbridge/api

FROM node:24.13.0-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY apps/api/package.json apps/api/

RUN --mount=type=cache,target=/root/.npm,id=phase11api-runtime \
    npm ci --omit=dev --workspace=@freshbridge/config --workspace=@freshbridge/contracts --workspace=@freshbridge/api --include-workspace-root

COPY --from=builder /app/packages/config/dist packages/config/dist
COPY --from=builder /app/packages/contracts/dist packages/contracts/dist
COPY --from=builder /app/apps/api/dist apps/api/dist

USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health/live || exit 1

CMD ["node", "apps/api/dist/server.js"]
