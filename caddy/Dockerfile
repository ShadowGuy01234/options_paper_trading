FROM node:22-alpine AS web-builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
RUN npm install --include-workspace-root --workspace=@paper-trade/shared --workspace=@paper-trade/web

COPY packages/shared packages/shared
COPY apps/web apps/web
RUN npm run build --workspace=@paper-trade/shared && npm run build --workspace=@paper-trade/web

FROM caddy:2-alpine
COPY caddy/Caddyfile /etc/caddy/Caddyfile
COPY --from=web-builder /app/apps/web/dist /srv/web
EXPOSE 80 443
