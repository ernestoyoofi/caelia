# Caelia

Single-workspace real-time network & hardware topology simulator berbasis
QEMU/KVM dengan kanvas visual interaktif (React Flow, ala Excalidraw).

Dokumen: [PRD.md](PRD.md) (termasuk keputusan final terkunci di §0),
[ARCHITECTURE.md](ARCHITECTURE.md), [DESIGN.md](DESIGN.md).

## Stack

- **Backend:** Go (`chi`-style stdlib routing, `coder/websocket`, SQLite
  `modernc.org/sqlite` WAL, `ip`/`tc` untuk data plane, `filippo.io/age`)
- **Frontend:** Vite + React 19 + TypeScript + Tailwind CSS v4 + HeroUI v3 +
  `@gravity-ui/icons` + React Flow + Zustand + xterm.js
- **Toolchain:** Bun untuk semua urusan frontend (package manager & scripts)

## Menjalankan (Docker)

Ringkasan: dua varian image di GHCR (`ghcr.io/ernestoyoofi/caelia`):
`full` (membawa base image contoh: Alpine, CHR, OpenWrt) dan `clean`
(tanpa bundle image; unduh/impor sendiri lewat UI).

```bash
cd docker
CAELIA_SETUP_KEY=ganti-dengan-kunci-setup-kuat docker compose up -d
# buka http://localhost:8080, selesaikan setup pertama dengan kunci tersebut
# (bila CAELIA_SETUP_KEY kosong, key digenerate dan tercetak di log container)
```

Container membutuhkan akses host: `/dev/kvm`, `/dev/net/tun`, dan kapabilitas
`NET_ADMIN` (lihat `docker/docker-compose.yml`).

## Menjalankan (Development)

```bash
# backend (setup key boleh kosong: key digenerate dan tercetak di log)
export CAELIA_SETUP_KEY=dev-setup-key
go run ./cmd/caelia            # http://localhost:8080, selesaikan setup di UI

# frontend (terminal lain)
cd web
bun install
bun run dev                    # http://localhost:5173 (proxy /api ke :8080)
```

Base image dibaca dari `base-images/` (atau `CAELIA_BASE_DIR`). Arsip hasil
export disimpan di `<data>/exports/` dan dikelola dari WebUI
(Backup / Arsip): unduh, hapus, atau impor kembali — import menjalankan
ulang node sesuai `desired_state` saat arsip dibuat.

## CI/CD

GitHub Actions (`.github/workflows/`):

- `ci.yml` — tiap push/PR: `go vet` + `go test` + build Go; `bun ci` +
  typecheck + build frontend.
- `docker.yml` — build varian `clean` & `full` ke GHCR (public), `linux/amd64`.
- `release.yml` — tag `v*` membuat GitHub Release berisi binary linux/amd64.

## Environment Variables

| Variable | Default | Keterangan |
|---|---|---|
| `CAELIA_ADDR` | `:8080` | Alamat listen HTTP |
| `CAELIA_DATA_DIR` | `data` | Direktori SQLite, node overlays, arsip |
| `CAELIA_WEB_DIR` | `web/dist` | Folder static frontend hasil build |
| `CAELIA_BASE_DIR` | `base-images` | Folder base image `qcow2` read-only |
| `CAELIA_QEMU` | `qemu-system-x86_64` | Binary QEMU |
| `CAELIA_SETUP_KEY` | digenerate (di log) | Kunci setup pertama: wajib dimasukkan di form setup frontend untuk membuat akun pertama. Setelah akun dibuat, key tidak berlaku lagi |
| `CAELIA_JWT_SECRET` | disimpan di DB | Secret JWT (hex) |

## Status Implementasi

Fase 1–2 selesai: engine QEMU/QMP + overlay + serial socket, link PtP &
bridge unmanaged switch via `ip`/`tc`, auth Argon2id + JWT 1 minggu (revoke
via DB), kanvas React Flow sesuai `DESIGN.md`, Inspector + cabling,
console TTY xterm, selection bar & rack, tour 7 langkah, export/import
`.caeliaboard` (+ age) dengan freeze VM, reconciler dengan auto-restart
maks. 2×. Mode 3D (Three.js preview dari graf yang sama) direncanakan
setelah editor 2D stabil.
