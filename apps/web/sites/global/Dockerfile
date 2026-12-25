FROM node:24-bookworm-slim AS source
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/web/sites/global/package.json apps/web/sites/global/package.json
COPY packages/global-shared/package.json packages/global-shared/package.json
RUN npm ci --workspace @anime/global-web --no-audit
COPY apps/web/src/components apps/web/src/components
COPY apps/web/src/lib/document.tsx apps/web/src/lib/document.tsx
COPY apps/web/sites/global apps/web/sites/global
COPY packages/global-shared packages/global-shared

FROM source AS reader-build
RUN npm run build:reader-api -w @anime/global-web

FROM node:24-bookworm-slim AS reader-api
WORKDIR /app
COPY --from=reader-build /app/node_modules/srvx ./node_modules/srvx
COPY --from=reader-build /app/apps/web/sites/global/dist/reader-api/reader-api.js ./reader-api.mjs
COPY --from=reader-build /app/apps/web/sites/global/dist/reader-api/art ./art
COPY --from=reader-build /app/apps/web/sites/global/dist/reader-api/brand ./brand
ENV NODE_ENV=production
ENV READER_API_HOST=0.0.0.0
USER node
CMD ["node", "reader-api.mjs"]

FROM source AS site-build
ARG VITE_FOLIO_ANALYTICS=0
ARG WALLET_CHAIN_ID=84532
ENV FOLIO_WORKER_FULL_SITE=true
RUN npm run build -w @anime/global-web

FROM nginx:stable-alpine AS site
RUN adduser -D -u 1000 folio-edge
COPY --from=site-build /app/apps/web/sites/global/dist/site/ /usr/share/nginx/html/
