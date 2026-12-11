# syntax=docker/dockerfile:1
FROM node:24.13.0-alpine AS web-builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/web/package.json apps/web/

RUN --mount=type=cache,target=/root/.npm,id=phase11web-builder \
    npm ci --workspace=@freshbridge/contracts --workspace=@freshbridge/web --include-workspace-root

COPY packages/contracts packages/contracts
COPY apps/web apps/web

RUN --mount=type=cache,target=/root/.npm,id=phase11web-builder \
    npm run build --workspace=@freshbridge/contracts \
 && npm run build --workspace=@freshbridge/web

FROM nginx:1.27.4-alpine AS runtime
COPY infra/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=web-builder /app/apps/web/dist /usr/share/nginx/html

EXPOSE 80
HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/nginx-health || exit 1
