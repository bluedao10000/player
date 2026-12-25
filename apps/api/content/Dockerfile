FROM golang:1.25-alpine AS go-base
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY db/content ./db/content
COPY apps/agent ./apps/agent
COPY apps/api/content/internal ./apps/api/content/internal
ENV CGO_ENABLED=0

FROM go-base AS content-build
COPY apps/api/content/cmd/knowledge-content ./apps/api/content/cmd/knowledge-content
RUN go build -trimpath -o /out/knowledge-content ./apps/api/content/cmd/knowledge-content

FROM go-base AS ops-build
COPY apps/api/content/*.go ./apps/api/content/
COPY apps/api/internal/servers ./apps/api/internal/servers
COPY apps/api/internal/config ./apps/api/internal/config
COPY apps/api/content/cmd/knowledge-ops ./apps/api/content/cmd/knowledge-ops
RUN go build -trimpath -o /out/knowledge-ops ./apps/api/content/cmd/knowledge-ops

FROM go-base AS admin-build
COPY apps/api/content/admin/cmd ./apps/api/content/admin/cmd
RUN go build -trimpath -o /out/ ./apps/api/content/admin/cmd/...

FROM alpine:3.22 AS runtime
RUN apk add --no-cache ca-certificates

FROM runtime AS content
COPY --from=content-build /out/knowledge-content /usr/local/bin/
USER 65534:65534
CMD ["knowledge-content"]

FROM runtime AS ops
COPY --from=ops-build /out/knowledge-ops /usr/local/bin/
USER 65534:65534
CMD ["knowledge-ops"]

FROM runtime AS admin
RUN apk add --no-cache openssh-client && mkdir -p /var/lib/knowledge/archive && chown 65534:65534 /var/lib/knowledge/archive
COPY --from=admin-build /out/ /usr/local/bin/
COPY --from=content-build /out/knowledge-content /usr/local/bin/
USER 65534:65534
CMD ["knowledge", "--help"]
