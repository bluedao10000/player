FROM golang:1.25-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY apps/agent ./apps/agent
RUN CGO_ENABLED=0 go build -trimpath -o /out/inference ./apps/agent/cmd/inference

FROM alpine:3.22
RUN apk add --no-cache ca-certificates
COPY --from=build /out/inference /usr/local/bin/
USER 65534:65534
CMD ["inference"]
