FROM node:24-bookworm-slim AS build

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
RUN npm ci --include=dev --include=optional --no-audit --no-fund

COPY . .
RUN mkdir -p public && npm run build

FROM node:24-bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates chromium fontconfig fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    OPS_APP_ROOT=/app \
    CHROMIUM_PATH=/usr/bin/chromium

COPY --from=build --chown=node:node /app/.next/standalone/ ./
COPY --from=build --chown=node:node /app/.next/static/ ./.next/static/
COPY --from=build --chown=node:node /app/public/ ./public/
COPY --from=build /app/.pi/skills/folio-campaign/SKILL.md ./.pi/skills/folio-campaign/SKILL.md

COPY scripts/batch-loop.cjs scripts/start-batch.cjs ./
USER node
EXPOSE 3000
CMD ["node", "start-batch.cjs"]
