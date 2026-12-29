# syntax=docker/dockerfile:1

# ---------- Frontend (Bun) ----------
FROM oven/bun:1 AS web-build
WORKDIR /web
COPY web/package.json web/bun.lock ./
RUN bun ci
COPY web/ ./
RUN bun run build

# ---------- Backend (Go) ----------
FROM golang:1.24-alpine AS go-build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/
COPY --from=web-build /web/dist ./internal/webdist/dist
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /caelia ./cmd/caelia

# ---------- Runtime base ----------
FROM debian:bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends \
      qemu-system-x86 qemu-utils iproute2 ethtool wireguard-tools \
      nftables iputils-ping xorriso ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=go-build /caelia /usr/local/bin/caelia
RUN mkdir -p /data/workspaces /data/exports /data/base-images /run/caelia \
    && chown -R root:root /data
VOLUME ["/data"]
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/caelia"]

# ---------- Variant: clean (no bundled images) ----------
FROM runtime AS clean

# ---------- Variant: full (ready to emulate, bundled base images) ----------
FROM runtime AS full
COPY base-images/ /data/base-images/
