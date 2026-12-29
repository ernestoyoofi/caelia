# Caelia

> "A modern workspace network & hardware topology based on QEMU with an interactive canvas"

Caelia is a single-workspace, real-time network and hardware topology
simulator. Build labs visually on an Excalidraw-style canvas, connect real
virtual machines to each other, and break things at Layer 1 (attenuation,
loss, flapping) the way physical media would.

## Features

- **Real virtualization:** QEMU/KVM guests (MikroTik CHR, OpenWrt, FRR,
  Alpine, custom images), qcow2 overlays on read-only base templates,
  deterministic PCI slots and strict per-port MAC binding.
- **Hardware-accurate profiles:** series templates (RB951Ui, CCR1009-style,
  managed/unmanaged switches, laptop/PC/server) lock port counts, types,
  speeds, firmware, and machine types. Custom Nodes are completely free-form.
- **Layer-1/media simulation:** copper and fiber cable profiles with rated
  speeds, SFP attenuation margins, HTB/DSL/cable passive nodes, `tc`
  rate/delay/loss impairment, and flapping workers. Carrier state in the
  guest follows the actual cabling.
- **Networking modes:** native tap + Linux bridges when the host provides
  `/dev/net/tun`, with an automatic socket/multicast fallback (and a clear
  warning) when it does not.
- **Outside access nodes:**
  - **Cloud:** one NAT gateway node (interface IP default `10.0.0.1/22`)
    giving every wired VM internet access through the host. The segment
    activates automatically when a wired VM starts. VMs must use an address
    in the same prefix and set their default gateway to the cloud interface
    IP (for example RouterOS: `/ip route add gateway=10.0.0.1`).
  - **Exposes:** a WireGuard-powered access node (default port `4571`,
    configurable). Create clients in Config; each gets a tunnel IP in
    `10.0.5.0/24`, and the workspace expose subnet is `10.0.6.0/24`
    (gateway `10.0.6.1`). Client `AllowedIPs` contains only the exposed
    subnets, never `0.0.0.0/0`.
  - **Tailnet:** a Tailscale-backed node (auth key at creation, custom
    advertised subnet). Any number of Tailnet nodes can exist and connect
    onward into the workspace, including to Cloud and Exposes.
- **Canvas:** React Flow workspace with racks (draggable, resizable,
  auto-fitting), shapes, text labels, and sticky notes; right-click node
  menus; live drag relay so every connected device watches nodes move.
- **Shared console:** one fullscreen TTY session per node, live for every
  attached device, with scrollback for late joiners. Closing the console
  hides it without losing the session.
- **Realtime everything:** power state, create/edit/delete, cabling, and
  grouping changes are broadcast as notifications to all connected
  devices, with a live "N devices online" presence pill.
- **Portable labs:** export/import `.caeliaboard` archives (optionally
  `age`-encrypted as a `.key`/`.open` pair), stored on the host and managed
  from the UI. Exports freeze running VMs and resume them afterwards.
- **Recovery:** the backend can die without killing guests; a reconciler
  re-adopts running QEMUs, restarts a crashed guest at most once, and
  treats guest-initiated poweroff as a normal shutdown.
- **Auth:** first-run setup protected by a backend setup key, Argon2id
  passwords, revocable 1-week JWT sessions, and login rate limiting.

## Stack

- **Backend:** Go (`coder/websocket`, SQLite `modernc.org/sqlite` WAL,
  `ip`/`tc`/`nft` host networking, `filippo.io/age`), serving the embedded
  frontend from the same binary. No nginx required.
- **Frontend:** Vite + React 19 + TypeScript + Tailwind CSS v4 + HeroUI v3
  + `@gravity-ui/icons` + React Flow + Zustand + xterm.js + framer-motion.
- **Toolchain:** Bun for everything frontend (package manager and scripts).
- **Images:** multi-arch Docker images (`linux/amd64` and `linux/arm64`)
  published to GHCR.

## Installation

Requirements first, whichever method you choose:

- A Linux host (bare metal, VM, or LXC/container with the devices passed through)
- `/dev/kvm` accessible and usable by the server process (for hardware acceleration)
- `/dev/net/tun` accessible (for native tap networking; without it Caelia
  falls back to slower socket/multicast networking with warnings)
- `NET_ADMIN` capability for bridges/taps/WireGuard/NAT
- QEMU (`qemu-system-x86_64`), `iproute2`, `ethtool`, `nftables`, `xorrisofs`,
  and WireGuard tools on the host for the manual method; the Docker image
  bundles them

### Method 1: Docker image (recommended)

Two variants are published to `ghcr.io/ernestoyoofi/caelia` as multi-arch
images (amd64 + arm64):

- `full` (also `latest`): bundles example base images (Alpine, CHR, OpenWrt)
  and is ready to emulate out of the box.
- `clean`: no bundled images; download or upload your own through the UI.

```bash
cd docker
CAELIA_SETUP_KEY=replace-with-a-strong-setup-key docker compose up -d
# open http://localhost:8080 and finish first-run setup with that key
# (when CAELIA_SETUP_KEY is empty, a key is generated and printed in the container log)
```

Or run it directly:

```bash
docker run -d --name caelia \
  --device=/dev/kvm --device=/dev/net/tun --cap-add=NET_ADMIN \
  -p 8080:8080 -v caelia-data:/data \
  -e CAELIA_SETUP_KEY=replace-with-a-strong-setup-key \
  ghcr.io/ernestoyoofi/caelia:latest
```

On first start the UI shows the setup screen: enter the setup key held by
the server operator, then choose your username and password. The key stops
working permanently once the first account exists.

### Method 2: Manual install on the host

You need Go, Bun, QEMU, and the host tools listed above.

```bash
git clone git@github.com:ernestoyoofi/caelia.git
cd caelia

# frontend build (embedded into the Go binary)
cd web && bun install && bun run build && cp -r dist ../internal/webdist/dist
cd ..

# backend binary (add GOARCH=arm64 / GOOS/GOARCH as needed)
go build -trimpath -o caelia ./cmd/caelia

# base images: place read-only templates in base-images/
# (alpine-virt.qcow2, chr.qcow2, openwrt.qcow2 -- or upload later via Config)

# run (the setup key may stay empty: one is generated and printed in the log)
CAELIA_SETUP_KEY=dev-setup-key ./caelia
# open http://localhost:8080 and finish first-run setup
```

Release builds on GitHub provide the same single binary per architecture
(`caelia-<version>-linux-amd64` and `caelia-<version>-linux-arm64`) with the
web UI already embedded: download, `chmod +x`, run.

For frontend development with hot reload instead:

```bash
go run ./cmd/caelia                 # backend on :8080
cd web && bun install && bun run dev # Vite on :5173, proxies /api to :8080
```

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `CAELIA_ADDR` | `:8080` | HTTP listen address |
| `CAELIA_DATA_DIR` | `data` | Directory for SQLite, node overlays, archives |
| `CAELIA_WEB_DIR` | `web/dist` | Built frontend folder (dev fallback; production serves the embedded build) |
| `CAELIA_BASE_DIR` | `base-images` | Read-only base image (`qcow2`/`iso`) folder |
| `CAELIA_QEMU` | `qemu-system-x86_64` | QEMU binary |
| `CAELIA_SETUP_KEY` | generated (in log) | First-run setup key: must be entered in the frontend setup form to create the first account. Stops working once the account exists |
| `CAELIA_JWT_SECRET` | stored in DB | JWT secret (hex) |
| `CAELIA_EXPOSE_PORT` | `4571` | UDP listen port of the Exposes (WireGuard) node |

## CI/CD

GitHub Actions (`.github/workflows/`):

- `ci.yml` - on every push/PR: `go vet` + `go test` + Go build; `bun ci` +
  typecheck + frontend build.
- `docker.yml` - builds `clean` and `full` variants per architecture on
  separate runners (amd64 and arm64), then merges them into multi-arch
  manifests on GHCR (public). Tags: `clean`, `full`, `latest` (full, on
  release tags), `<version>`, `<version>-clean`, and per-arch
  `<variant>-amd64` / `<variant>-arm64`.
- `release.yml` - tag `v*` builds the embedded single-binary releases for
  linux/amd64 and linux/arm64 and attaches them (with `sha256sums.txt`) to
  the GitHub Release.

## Contributing

Contributions are welcome. A few ground rules keep the project coherent:

- Work on `main`-based branches and open a pull request; CI (Go vet/test,
  frontend typecheck/build) must pass.
- Keep the backend dependency-light (stdlib-first; new dependencies need a
  clear reason) and the frontend on the established stack
  (TypeScript + HeroUI + Gravity icons + React Flow).
- UI text is English-only. Destructive actions need the shared HeroUI
  confirmation dialog. Node identity is the immutable UID: never key
  relations off display names.
- Test networking changes end to end when you can (boot a guest pair and
  ping it); note in your PR whether the host had KVM/tap or ran the socket
  fallback.
- Base images are never committed: they are templates downloaded from
  official upstreams or built locally, and node disks are per-node overlays
  on top of them.

## License

Apache-2.0. See the project repository for details.
