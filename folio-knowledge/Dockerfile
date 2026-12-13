FROM golang:1.25-alpine AS go-base
WORKDIR /src
COPY --from=shared_agent / /folio-agent/go/
COPY database/go.mod database/go.sum ./database/
COPY database/migrations ./database/migrations/
COPY apps/api/go.mod apps/api/go.sum ./apps/api/
RUN go -C apps/api mod download
COPY apps/api/internal ./apps/api/internal/
ENV CGO_ENABLED=0

FROM go-base AS content-build
COPY apps/api/cmd/knowledge-content ./apps/api/cmd/knowledge-content/
RUN go -C apps/api build -trimpath -o /out/knowledge-content ./cmd/knowledge-content

FROM go-base AS ops-build
COPY apps/api/cmd/knowledge-ops ./apps/api/cmd/knowledge-ops/
RUN go -C apps/api build -trimpath -o /out/knowledge-ops ./cmd/knowledge-ops

FROM go-base AS admin-build
COPY apps/admin/go.mod apps/admin/go.sum ./apps/admin/
RUN go -C apps/admin mod download
COPY apps/admin/cmd ./apps/admin/cmd/
RUN go -C apps/admin build -trimpath -o /out/ ./cmd/knowledge ./cmd/knowledge-feed ./cmd/backup-report ./cmd/reader-release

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
