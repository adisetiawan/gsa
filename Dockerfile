# syntax=docker/dockerfile:1
# Multi-stage build on Debian slim (ADR 0001). The API runs its TypeScript
# directly under Bun; only the SPA is compiled.

ARG BUN_VERSION=1.3.5

# --- deps: full install (dev deps are needed to build the SPA) -------------
FROM oven/bun:${BUN_VERSION}-slim AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN bun install --frozen-lockfile

# --- build: vite build → apps/api/public ------------------------------------
FROM deps AS build
COPY . .
RUN bun run build

# --- prod-deps: runtime dependencies only ------------------------------------
FROM oven/bun:${BUN_VERSION}-slim AS prod-deps
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN bun install --frozen-lockfile --production

# --- runtime ------------------------------------------------------------------
FROM oven/bun:${BUN_VERSION}-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    DATABASE_PATH=/data/gsa.sqlite \
    UPLOADS_DIR=/uploads \
    PUBLIC_DIR=/app/apps/api/public

COPY --from=prod-deps /app ./
COPY package.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
COPY --from=build /app/apps/api/public apps/api/public

# sharp ships native libvips binaries: fail the build here, not at the first avatar upload.
RUN cd apps/api && bun -e "await require('sharp')({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).webp().toBuffer()" \
 && mkdir -p /data /uploads && chown bun:bun /data /uploads

USER bun
EXPOSE 3000
VOLUME ["/data", "/uploads"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "const r = await fetch('http://localhost:3000/api/health'); process.exit(r.ok ? 0 : 1)"
CMD ["bun", "apps/api/src/index.ts"]
