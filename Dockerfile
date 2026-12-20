# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run typecheck && npm run build

FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# better-sqlite3 ships prebuilt binaries for musl; the line after checks that they load.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force \
 && node -e "new (require('better-sqlite3'))(':memory:').exec('CREATE VIRTUAL TABLE t USING fts5(a)')"

FROM node:24-alpine
RUN apk add --no-cache su-exec tini tzdata \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/config PORT=8484 PUID=1000 PGID=1000
COPY package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY docker/entrypoint.sh /usr/local/bin/entrypoint
COPY docker/curatarr.sh /usr/local/bin/curatarr
RUN chmod +x /usr/local/bin/entrypoint /usr/local/bin/curatarr
VOLUME /config
EXPOSE 8484
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" || exit 1
ENTRYPOINT ["/sbin/tini", "--", "entrypoint"]
CMD ["node", "--enable-source-maps", "/app/dist/server/index.js"]
