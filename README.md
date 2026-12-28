# Caelia

Single-workspace real-time network & hardware topology simulator based on
QEMU/KVM with an interactive canvas (React Flow, Excalidraw-style).

Docs: [DESIGN.md](DESIGN.md) for the UI/canvas design. Product and
architecture specifications are kept locally and are not tracked in git.

## Stack

- **Backend:** Go (stdlib routing, `coder/websocket`, SQLite
  `modernc.org/sqlite` WAL, `ip`/`tc` data plane, `filippo.io/age`)
- **Frontend:** Vite + React 19 + TypeScript + Tailwind CSS v4 + HeroUI v3 +
  `@gravity-ui/icons` + React Flow + Zustand + xterm.js
- **Toolchain:** Bun for everything frontend (package manager and scripts)

## Running (Docker)

Rundown: two image variants on GHCR (`ghcr.io/ernestoyoofi/caelia`):
`full` (bundles example base images: Alpine, CHR, OpenWrt) and `clean`
(no bundled images; download or import your own through the UI).

```bash
cd docker
CAELIA_SETUP_KEY=replace-with-a-strong-setup-key docker compose up -d
# open http://localhost:8080 and finish first-run setup with that key
# (when CAELIA_SETUP_KEY is empty, a key is generated and printed in the container log)
```

The container needs host access: `/dev/kvm`, `/dev/net/tun`, and the
`NET_ADMIN` capability (see `docker/docker-compose.yml`).

## Running (Development)

```bash
# backend (the setup key may stay empty: one is generated and printed in the log)
export CAELIA_SETUP_KEY=dev-setup-key
go run ./cmd/caelia            # http://localhost:8080

# frontend (second terminal)
cd web
bun install
bun run dev                    # http://localhost:5173 (proxies /api to :8080)
```

Alternatively run a single Go binary that also serves the built frontend:
`bun run build` in `web/`, copy `web/dist/` to `internal/webdist/dist/`,
then `go build ./cmd/caelia` embeds the SPA into the binary. No nginx needed.

Base images are read from `base-images/` (or `CAELIA_BASE_DIR`). Exported
archives are stored under `<data>/exports/` and managed from the WebUI
(download or delete). Importing an archive re-runs its nodes according to
the `desired_state` captured at export time.

## CI/CD

GitHub Actions (`.github/workflows/`):

- `ci.yml` - on every push/PR: `go vet` + `go test` + Go build; `bun ci` +
  typecheck + frontend build.
- `docker.yml` - builds the `clean` and `full` variants to GHCR (public),
  `linux/amd64`.
- `release.yml` - tag `v*` creates a GitHub Release with a linux/amd64 binary.

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `CAELIA_ADDR` | `:8080` | HTTP listen address |
| `CAELIA_DATA_DIR` | `data` | Directory for SQLite, node overlays, archives |
| `CAELIA_WEB_DIR` | `web/dist` | Built frontend folder (dev fallback; production uses the embedded build) |
| `CAELIA_BASE_DIR` | `base-images` | Read-only base image (`qcow2`) folder |
| `CAELIA_QEMU` | `qemu-system-x86_64` | QEMU binary |
| `CAELIA_SETUP_KEY` | generated (in log) | First-run setup key: must be entered in the frontend setup form to create the first account. Stops working once the account exists |
| `CAELIA_JWT_SECRET` | stored in DB | JWT secret (hex) |

## Implementation Status

Phases 1-2 done: QEMU/QMP engine with overlays and serial sockets, PtP links
and unmanaged-switch bridges via `ip`/`tc`, Argon2id auth with 1-week
revocable JWT, React Flow canvas per `DESIGN.md`, inspector with cabling,
shared xterm TTY sessions, selection panel and racks, 7-step tour,
`.caeliaboard` export/import (+ age) with VM freeze, reconciler with at most
2 automatic restarts, and tap-to-socket fallback networking when the host
has no usable `/dev/net/tun`. Optional 3D preview is planned after the 2D
editor stabilizes.
