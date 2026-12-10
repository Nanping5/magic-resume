# syntax=docker.io/docker/dockerfile:1

FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN npm install -g corepack@latest && corepack enable
WORKDIR /app

FROM base AS deps
ARG NPM_REGISTRY=https://registry.npmjs.org
COPY package.json pnpm-lock.yaml ./
ENV PUPPETEER_SKIP_DOWNLOAD=1 \
    PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=1 \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --registry="${NPM_REGISTRY}"

FROM deps AS builder
ARG VITE_SITE_URL
ENV VITE_SITE_URL=$VITE_SITE_URL
ENV NODE_OPTIONS=--max-old-space-size=1280
COPY . .
RUN pnpm run build && pnpm prune --prod

FROM base AS runner
ARG ALPINE_MIRROR=
ENV NODE_ENV=production
WORKDIR /app

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nodeapp
RUN if [ -n "$ALPINE_MIRROR" ]; then sed -i -E "s#https://[^/]*alpinelinux\\.org#${ALPINE_MIRROR}#g" /etc/apk/repositories; fi \
    && apk add --no-cache tini chromium fontconfig font-dejavu font-noto-cjk
RUN mkdir -p /app/data && chown -R nodeapp:nodejs /app/data

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/config ./config
COPY --from=builder /app/server.mjs ./server.mjs

USER nodeapp

EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV DATABASE_PATH=/app/data/nam-resume.db

VOLUME ["/app/data"]

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server.mjs"]
