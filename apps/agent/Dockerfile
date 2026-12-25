FROM node:24-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends fontconfig fonts-noto-cjk && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY apps/agent/package.json apps/agent/package.json
RUN npm ci --workspace folio-agent --omit=dev --ignore-scripts --no-audit
COPY apps/agent/src apps/agent/src
RUN install -d -m 0700 -o node -g node /state /media
CMD ["sh","-ec","chown node:node /media && exec setpriv --reuid=node --regid=node --init-groups node apps/agent/src/server.ts"]
