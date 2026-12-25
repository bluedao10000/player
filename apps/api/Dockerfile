FROM golang:1.25-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY db ./db
COPY apps/agent ./apps/agent
COPY apps/api ./apps/api
RUN CGO_ENABLED=0 go build -trimpath -o /out/api ./apps/api/cmd/api

FROM alpine:3.22
RUN apk add --no-cache ca-certificates
COPY --from=build /out/* /usr/local/bin/
RUN mkdir -p /var/lib/knowledge/archive && chown 65534:65534 /var/lib/knowledge/archive
USER 65534:65534
CMD ["api"]
