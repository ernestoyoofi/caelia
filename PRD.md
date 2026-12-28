# PRD — Caelia

> Single-workspace real-time network & hardware topology simulator berbasis QEMU/KVM dengan kanvas visual interaktif ala Excalidraw.

- **Nama Proyek:** Caelia
- **Target Pengguna:** Homelab, praktikum jaringan (TKJ), tutorial sekolah, eksperimen routing/switching (eBGP, iBGP, OSPF, VLAN)
- **Model Deployment:** Docker container (`--privileged` atau `NET_ADMIN` + `/dev/kvm` + `/dev/net/tun`) & Bare OS Linux
- **Arsitektur:** Single-workspace (1 workspace aktif langsung setelah login)
- **Status:** Keputusan final terkunci (v1.1) — lihat §0. Bagian lain dokumen ini adalah spesifikasi pendukung; bila bertentangan, §0 yang berlaku.

---

## 0. Keputusan Final (Terkunci)

| Area | Keputusan |
|---|---|
| Frontend | Vite + React 19 + **TypeScript** + Tailwind CSS v4 + **HeroUI v3** + `@gravity-ui/icons` (utama) + `react-icons` (brand/distro saja) |
| Kanvas | **React Flow untuk semua editor workspace.** Node card mengikuti `DESIGN.md` (judul `<Profil> - Node<N>`, rename bebas, **UID UUIDv7 immutable** terpisah dari nama; hapus node = hapus satu UID) |
| 3D | Opsional setelah 2D stabil: preview Three.js (`@react-three/fiber` v9) dari graf yang sama; node berbentuk kotak perangkat, rack = kotak besar berlampu; `z=0`, node mengikuti level rack. Editing 3D tidak wajib dan tidak boleh mengorbankan 2D |
| Toolchain | **Bun untuk semua** (package manager, script runner, CI via `oven-sh/setup-bun@v2` + `bun ci`, stage build Docker) |
| Backend | Go: `chi`, **`coder/websocket`** (pengganti `nhooyr.io/websocket`), `modernc.org/sqlite` (WAL), netlink, `filippo.io/age`, `log/slog` |
| Auth | **Argon2id**; setup pertama dilakukan dari frontend dengan **setup key** yang dipegang backend (`CAELIA_SETUP_KEY` atau digenerate dan dicetak sekali di log, hanya dibandingkan sebagai hash, rate-limited, dan mati permanen setelah akun pertama dibuat); JWT berumur **1 minggu**, `jti` tersimpan di DB dan dicabut saat logout. Rate limit login: maks 5×/1 menit dan 20×/5 menit per IP+username. Dukungan Postgres ditunda (layer repository disiapkan) |
| State & Recovery | Pisahkan `desired_power` vs `observed_state`: `created→provisioning→starting→running→stopping→stopped` + `crashed`/`error`, task-lock per node. Backend mati → QEMU tetap hidup; reconciler saat startup meng-adopt QEMU yang masih hidup via socket QMP. **Auto-restart maks 2×** hanya lewat reconciler (workspace dibuka/import); counter reset hanya saat user klik Start manual. Start manual pertama yang gagal tidak di-retry. Log sistem persisten di tabel `events` |
| L2 / Kabel | Link PtP = bridge privat berisi 2 tap (seperti kabel fisik). Unmanaged switch = bridge multi-port (`enoX`) tanpa VM. Media converter HTB A↔B = segmen fiber PtP; redaman menentukan zona kualitas (normal → loss via `tc netem` → LOS/flapping) berdasarkan sensitivitas penerima per profil SFP |
| Profil Hardware | Template per seri (mis. pilih Router → CCR1002) mengunci port, `pci_addr`, MAC slot, firmware (BIOS/UEFI sesuai kebutuhan), machine type, dan NIC guest. Firmware UEFI hanya bila image memang membutuhkan. Image/OS boleh diganti; menambah port tidak boleh — harus node baru. Profil bawaan terkurasi; jalur manual user = **Custom Node** |
| Custom QEMU Options | Bebas untuk semua argumen QEMU **kecuali area ethernet** (definisi `-netdev`/NIC/MAC/port) yang dikelola Caelia. Khusus Custom Node, ethernet diatur manual oleh user (ditandai `non-hw`) |
| Base Image | Docker varian **full** membawa contoh siap jalan (Alpine = compute, CHR = router — level free membatasi upload 1 Mbps/interface, OpenWrt = router/switch managed), diunduh dari upstream resmi saat build dengan sha256 ter-pin. Varian **clean** tidak membawa image. SwOS tidak punya image VM resmi → hanya via impor manual pengguna |
| Export / Backup | Arsip hasil export disimpan di host pada folder backup (`/data/exports`) dan dikelola dari WebUI (unduh/hapus). Selama export, semua VM yang hidup **di-freeze** (QMP `stop`), aksi lain diblokir; setelah file selesai ditulis, jeda 10 detik lalu otomatis `cont` (unpause) |
| Telemetri | Host: `/proc/<pid>` + statistik tap + QMP. Guest-agent dideteksi opsional (channel virtio-serial `org.qemu.guest_agent.0` + `guest-ping` ber-timeout); CHR umumnya tidak punya qemu-ga sehingga fallback host wajib selalu ada |
| CI/CD & Registry | GitHub Actions: `ci` (Go vet/test/build + Bun typecheck/build) tiap push/PR, `docker` ke **GHCR public** `ghcr.io/ernestoyoofi/caelia` (tag varian `clean`/`full`/`latest`, `linux/amd64`), `release` saat tag `v*`. Akun GitHub: `ernestoyoofi`, repo `caelia` (akses via SSH) |

---

## 1. Tujuan & Filosofi Produk

Caelia dirancang untuk menjembatani celah antara simulator logis (seperti Cisco Packet Tracer) yang terlalu disederhanakan dengan emulator jaringan berat/multi-tenant (seperti EVE-NG/PNETLab).

**Prinsip Utama:**
1. **Hardware Accuracy:** Jumlah port `router` dan `switch` dikunci sejak dibuat (*fixed port*). Penambahan port wajib melalui *replace & migration* node baru.
2. **Strict MAC Binding:** MAC address terkunci pada *slot* fisik virtual di QEMU/workspace, tidak berubah saat pindah kabel atau *import* arsip (kecuali *guest override* yang diizinkan di dalam MikroTik CHR).
3. **Zero-Overhead Layer 1/Media Simulation:** Perangkat pasif (HTB, DSL/Cable Modem, Unmanaged Switch) direpresentasikan sebagai objek visual + `tc` modifier / Linux Bridge tanpa menjalankan VM tambahan.
4. **Single Workspace & Fast Onboarding:** Tanpa RBAC/multi-tenant. Login -> langsung kerja, dilengkapi *guided tour* 2-node + *Machine Wizard* (mini cloud-init).
5. **Portable & Secure Archives:** Format `.caeliaboard` (`.tar.gz`) dan `.key.caeliaboard` (terenkripsi `age`) dengan pasangan kunci `.open.caeliaboard`.

---

## 2. Tech Stack

### Backend (Golang)
- **HTTP & WebSocket:** `chi` (atau `fiber`) + `nhooyr.io/websocket` / `gorilla/websocket`
- **Virtualisasi & Kontrol VM:** `os/exec` untuk `qemu-system-x86_64` (+ `/dev/kvm`), `qcow2` backing file, **QMP** (Unix Domain Socket) untuk lifecycle (`start`, `stop`, `system_reset`, `query-status`)
- **Console TTY:** Unix Domain Socket QEMU serial -> bidirectional stream ke WebSocket (`xterm.js`)
- **Networking Host:**
  - `github.com/vishvananda/netlink` (Linux Bridge, `tap`, `veth`, IP address, link state)
  - `tc` (`tbf`/`htb` untuk bandwidth cap, `netem` untuk delay/jitter/loss/flapping)
  - `wg` / `ip` / `nftables` (untuk `brdgtun0` WireGuard & NAT `pub1`)
- **Enkripsi Arsip:** `filippo.io/age` (enkripsi/dekripsi stream `.key.caeliaboard`)
- **Database State:** SQLite (`modernc.org/sqlite`, pure Go tanpa CGO) + JSON export (`caelia-workspace.json`)

### Frontend (Vite + React)
- **Build Tool:** Vite + React (JavaScript ES6)
- **Workspace Canvas:** **React Flow** (`@xyflow/react`)
  - Custom Nodes: `VMNode` (`compute`, `router`, `switch`, `custom`), `PassiveNode` (`htb`, `dsl-modem`, `cable-modem`, `unmanaged-switch`), `RackGroupNode` (container group ala Excalidraw), `ShapeNode` / `TextNode` (anotasi bebas).
  - Custom Edges: menampilkan status link (`up`/`down`/`LOS`/`flapping`), label port ringkas (`sfp1`, `combo1`, `eth0`), dan animasi/indikator trafik atau gangguan.
- **Console TTY:** `@xterm/xterm` + `@xterm/addon-fit`
- **Styling:** Tailwind CSS (nuansa minimalis, bersih, terang/monokrom)
- **State Management:** Zustand (sinkronisasi state React Flow, selection bar, inspector drawer, dan event WebSocket)

---

## 3. Struktur Direktori Proyek

```text
caelia/
├── cmd/
│   └── caelia/
│       └── main.go                  # Entry point server & graceful shutdown
├── internal/
│   ├── api/                         # HTTP handlers, auth middleware, WebSocket TTY & events
│   ├── auth/                        # Single-user login (username/password + session/JWT)
│   ├── archive/                     # Export/Import .caeliaboard & age (.key/.open)
│   ├── network/                     # netlink bridge/tap, tc tbf/netem, flapping worker, brdgtun0, pub1
│   ├── qemu/                        # Command builder, qcow2 overlay, QMP client, serial socket bridge
│   ├── validator/                   # Pre-flight validation workspace JSON, MAC, port budget, path traversal
│   ├── wizard/                      # Generator config drive (Machine Wizard) untuk Alpine Linux
│   └── workspace/                   # SQLite repository, state machine node & link
├── web/                             # Frontend Vite + React Flow
│   ├── src/
│   │   ├── components/
│   │   │   ├── canvas/              # React Flow wrapper, Custom Nodes, Custom Edges, Excalidraw shapes
│   │   │   ├── inspector/           # Node Drawer (RAM/CPU/Net, Cabling, Open Console Node)
│   │   │   ├── modals/              # Create Node, Machine Wizard, Export/Import .caeliaboard
│   │   │   ├── selection/           # Top-left "As selection (N)" bar & context menu
│   │   │   ├── terminal/            # xterm.js TTY modal/panel
│   │   │   └── tour/                # Guided onboarding tour (7 langkah, bisa di-skip)
│   │   ├── store/                   # Zustand store (workspace, nodes, edges, telemetry, events)
│   │   └── services/                # REST API & WebSocket clients
│   ├── index.html
│   └── package.json
├── docker/
│   ├── Dockerfile                   # Multi-stage build (Vite static + Go binary + qemu/iproute2/wg)
│   └── docker-compose.yml
└── base-images/                     # Base qcow2 read-only (alpine.qcow2, chr.qcow2, dll.)

```

---

## 4. Spesifikasi Fungsional

### 4.1 Autentikasi & Single Workspace

* Setup awal menentukan `username` dan `password` tunggal (via `.env` atau wizard pertama kali).
* Setelah login, pengguna langsung diarahkan ke kanvas **React Flow** utama tanpa halaman manajemen multi-project.

### 4.2 Tipe Node & Aturan Port (Hardware Accuracy)

| Tipe Node | Sub-Model / Mode | Port Bawaan | Ekspansi Port | Hypervisor |
| --- | --- | --- | --- | --- |
| **`router`** | Profil seri (mis. CCR1009-style, 4-eth) | *Fixed* sesuai profil | **Locked** (wajib replace & migrate) | QEMU (CHR/FRR) |
| **`switch`** | Managed (OpenWrt/SwOS) / Unmanaged | *Fixed* sesuai profil | **Locked** | QEMU / Linux Bridge (`enoX`) |
| **`compute`** | `laptop` | 1x Ethernet | **Locked** (tidak bisa tambah NIC) | QEMU (Alpine) |
| **`compute`** | `pc` | 1x atau 2x Ethernet | **Add PCIe NIC** (batas motherboard) | QEMU (Alpine) |
| **`compute`** | `server` | 2x Ethernet (default) | **PCIe NIC** + **Flexible/OCP Module** | QEMU (Alpine) |
| **`custom`** | Sandbox bebas | Bebas | Bisa *expand* (tanda warning `non-hw`) | QEMU |

**Aturan Tambahan Port:**

* **PCI Slot Locking:** Setiap port memiliki `pci_addr` tetap (`onboard`: `0x10+`, `flexible_module`: `0x18+`, `pcie_nic`: `0x20+`) agar urutan `ether1`/`eth0` di dalam guest tidak bergeser.
* **Combo Port Mutual Exclusion:** Port tipe `combo` dirender sebagai 2 socket (`combo1-rj45` & `combo1-sfp`) yang menunjuk ke 1 `port_id` yang sama. Mengaktifkan satu sisi otomatis mengunci sisi lainnya.
* **MAC Strict:** MAC disimpan per `port_id`. Pindah kabel / *rewire* tidak mengubah MAC port. Pengecualian *override* MAC hanya diizinkan di level *guest OS* **MikroTik CHR**.

### 4.3 Konvensi Penamaan Interface

* **`ethX` / `veth`:** Interkoneksi point-to-point antar VM QEMU.
* **`enoX`:** Port virtual pada *unmanaged switch* (Linux Bridge).
* **`sfpX` / `comboX`:** Label port optik/combo pada profil hardware.
* **`pubX` (mis. `pub1`):** Uplink ke internet publik via NAT Docker/Host (*on-demand*).
* **`brdgtun0` (Bridge Tunnel):** Tunnel WireGuard membawa **2 IP**:
1. **Client Gateway IP** (mis. `10.16.20.1/24`) untuk akses klien dari luar ke dalam lab.
2. **Management IP** untuk akses langsung ke console/SSH/WinBox tanpa mengganggu *routing* utama lab.



### 4.4 Passive/Media Nodes & Simulasi Gangguan Layer 1

Node pasif (`0 MB RAM`, murni metadata + `tc` modifier):

* **`htb-converter` (Fiber ↔ LAN):** Memutus *link* (`ip link down`) jika `power: off`, membatasi *rate* sesuai spek HTB, dan memicu *LOS/flapping* jika redaman melewati ambang batas (mis. `-24 dBm`).
* **`dsl-modem` / `cable-modem`:** Menerapkan bandwidth asimetris (upload/download via `tc`), *delay/jitter* (`netem`), dan *MTU clamping* (mis. `1492`).
* **Profil Kabel & Optik:**
* Tembaga: `Cat5` (100M), `Cat5e`/`Cat6` (1G), `Cat6A`/`Cat7` (10G).
* Fiber: `SFP-1G`, `SFP+-10G`, `Double SFP` (menyimpan metadata `vendor`, `wavelength`, `tx_dbm`, `rx_dbm`, `loss_db`).


* **Flapping Worker (Go):** Jika status link masuk mode `flap`, worker Go men-toggle *link state* (`down/up`) dan `tc netem` sesuai interval, sekaligus mendorong event `link_flap`/`LOS` ke UI via WebSocket.

### 4.5 Machine Wizard (Mini Cloud-Init untuk `compute`)

Khusus node `compute` (Alpine/Linux), tanpa SSH key:

* `username` & `password`
* `dns_internal` (search domain / zona lokal) & `dns_server`
* Konfigurasi IP statis/DHCP & gateway per `ethernet` (dicocokkan via `port_id` / MAC slot).
* Diimplementasikan melalui *config drive* kecil (ISO/FAT) saat *first boot* tanpa memodifikasi *base image*.

### 4.6 Kanvas React Flow, Selection Bar & Inspector

* **Visual & Label Anti-Bingung:** Di kanvas tampil ringkas (`sfp1`, `eth0`). Saat port diklik, tampil detail lengkap: **`sfp1` (as `ethernet1` on virtual)** + `pci_addr`, `mac`, `host_if`, status link, dan kontrol media/redaman.
* **Shape & Rack Group (Ala Excalidraw):** Pengguna dapat menggambar kotak/label teks/warna dan melakukan *grouping* ke **Rack** (tanpa grup gedung). Perubahan posisi/rack tidak mengganggu proses QEMU.
* **Selection Bar (`As selection (N)`) & Klik Kanan:**
* `Group to rack` (membuat `rack-<uid>`)
* `Ungroup from rack`
* `Rename rack`
* `Turn on all selection` (boot berurutan)
* `Shutdown all selection` (graceful ACPI via QMP, hormati task/lock rule)
* `Turn off all selection (force)` (hard off, bypass task/lock rule dengan konfirmasi ekstra)


* **Node Inspector & Console TTY:**
* Klik node -> muncul panel telemetri (RAM usage, CPU, network rx/tx, lock indicator, status power) + tombol **"Open Console Node"** di paling atas untuk membuka terminal **TTY** via `xterm.js`.
* Bagian **Cabling** di bawahnya menampilkan daftar port dan tombol **`New cable network`**.
* Tombol tambahan (polish): **"Reset Disk to Base"** (menghapus overlay `qcow2` dan membuat ulang dari backing file).



### 4.7 Guided Onboarding Tour (7 Langkah, Bisa di-Skip)

Muncul otomatis saat workspace kosong (`0 node`):

1. Kenalan tombol **`New node`** & penjelasan 3 tipe node.
2. Buat 2 node tipe **`compute`** (Alpine) — opsional memakai **Machine Wizard**.
3. Klik `node-1` -> scroll ke **Cabling** -> klik **`New cable network ethernet 1`**.
4. Klik `node-2` -> pilih port target (`eth0` / `eth1`).
5. Klik salah satu node -> tekan **Open Console Node** (TTY `xterm.js`).
6. Set IP statis (`192.168.1.1/24` & `192.168.1.2/24`) via `ip addr` bawaan Alpine (jika belum via Machine Wizard).
7. `ping` dua arah antara `node-1` dan `node-2` untuk verifikasi koneksi.

---

## 5. Spesifikasi Format `.caeliaboard` & Enkripsi `age`

### 5.1 Struktur Arsip (`.tar.gz` Valid)

```text
lab.caeliaboard (tar.gz)
├── caelia-workspace.json       # Wajib: node, ports, MAC, link, redaman, rack, shapes, desired is_on
├── volumes/                    # Opsional: hanya jika "Save configure with all volumes"
│   └── <node_id>-disk0.qcow2   # Mendukung .qcow2, .img, .vmdk + checksum sha256
└── bridge-tunnel/              # Opsional: config WireGuard hub & peer client
    ├── server/wg-brdgtun0.conf
    └── clients/<name>.conf

```

### 5.2 Mode Export & Keamanan

* **`.caeliaboard` (Standar):** Menampilkan *warning* jika terdapat kredensial (`Machine Wizard` password / `bridge-tunnel` private key). Tersedia opsi *checkbox* **"Strip secrets"**.
* **`.key.caeliaboard` + `.open.caeliaboard` (Terenkripsi `age`):**
* Arsip `tar.gz` dienkripsi penuh menggunakan `age` menjadi `.key.caeliaboard`.
* File kunci dekripsi (`AGE-SECRET-KEY-1...`) diekspor terpisah sebagai `.open.caeliaboard`.
* **Import di WebUI:** Unggah `.key.caeliaboard` -> sistem mendeteksi header `age-encryption.org/v1` -> meminta unggahan `.open.caeliaboard` -> dekripsi *stream* langsung ke `gzip`/`tar` tanpa menulis file perantara tak terenkripsi.
* **CLI Recovery:** `age -d -i lab.open.caeliaboard lab.key.caeliaboard | tar -xzf - -C ./extracted`



### 5.3 Validasi Pre-Flight (Backend Go)

Sebelum menerapkan workspace atau menyalakan VM setelah import:

1. Validasi `schema_version` dan field wajib pada `caelia-workspace.json`.
2. Validasi format & keunikan MAC di seluruh workspace.
3. Validasi batas port per tipe/sub-model & *mutual exclusion* port `combo`.
4. Anti *path traversal* (`..`, symlink) saat ekstrak arsip `tar.gz`.
5. Verifikasi `sha256` & format disk di `volumes/`.
6. Cek bentrok subnet pada `bridge-tunnel/` (`brdgtun0`) dan `pub1`.
7. Eksekusi `desired_state.is_on: true` secara berurutan setelah jaringan siap.

---

## 6. Kontrak API & WebSocket (Ringkas)

### REST Endpoints

* `POST /api/auth/login` — Login single-workspace
* `GET /api/workspace` — Ambil state penuh (nodes, edges, racks, shapes, host resource summary)
* `POST /api/nodes` — Buat node baru (validasi chassis/port budget & generate overlay `qcow2` / config drive)
* `DELETE /api/nodes/:id` — Hapus node & bersihkan `tap`/overlay
* `POST /api/nodes/:id/reset-disk` — Factory reset overlay `qcow2` ke base image
* `POST /api/workspace/nodes/power` — Batch power (`start`, `shutdown`, `force_off`, `bypass_task_rules`, `bypass_lock_rules`)
* `POST /api/racks/group` / `POST /api/racks/:id/rename` / `POST /api/racks/:id/ungroup`
* `POST /api/links` / `PATCH /api/links/:id` / `DELETE /api/links/:id` — Create, rewire, update media/redaman/flapping
* `POST /api/archive/export` — Stream `.caeliaboard` atau `.key.caeliaboard` + `.open.caeliaboard`
* `POST /api/archive/import` — Multipart upload + pre-flight validation + restore

### WebSocket Endpoints

* `WS /api/ws/events` — Push real-time untuk telemetri CPU/RAM/Net, status `link_up`/`link_down`/`LOS`/`flapping`, dan log event terpusat
* `WS /api/ws/tty/:nodeId` — Bidirectional stream ke serial UNIX socket QEMU untuk `xterm.js`

---

## 7. Contoh Skema Inti (`caelia-workspace.json`)

```json
{
  "schema_version": "1.0",
  "workspace_name": "isp-lab-4as",
  "racks": [
    { "id": "rack-8f3a1c", "name": "Rack Core", "x": 120, "y": 80, "width": 520, "height": 340, "node_ids": ["n-r1", "n-r2"] }
  ],
  "nodes": [
    {
      "id": "n-r1",
      "name": "Router-ISP1",
      "type": "router",
      "profile": "mikrotik-ccr1009-style",
      "desired_state": { "is_on": true },
      "locked": false,
      "position": { "x": 180, "y": 140 },
      "ports": [
        {
          "port_id": "p0",
          "ui_label": "combo1",
          "kind": "combo",
          "guest_iface": "ether1",
          "pci_addr": "0x10",
          "mac": "52:54:00:10:01:01",
          "host_if": "tap-r1-p0",
          "active_socket": "sfp"
        },
        {
          "port_id": "p1",
          "ui_label": "sfp1",
          "kind": "sfp+",
          "guest_iface": "ether2",
          "pci_addr": "0x11",
          "mac": "52:54:00:10:01:02",
          "host_if": "tap-r1-p1"
        }
      ]
    }
  ],
  "links": [
    {
      "id": "l-1",
      "source": { "node_id": "n-r1", "port_id": "p1" },
      "target": { "node_id": "n-r2", "port_id": "p1" },
      "media": {
        "profile": "sfp+-10g-lr",
        "vendor": "MikroTik S+31DLC10D",
        "rate_mbps": 10000,
        "tx_dbm": -2.1,
        "rx_dbm": -4.5,
        "loss_db": 2.4,
        "flapping": false
      }
    }
  ],
  "shapes": [],
  "texts": []
}

```

---

## 8. Roadmap Implementasi (Tahapan Pembuatan)

1. **Phase 1 — Core Engine (Go):**
* Implementasi `qemu` runner (1 Alpine & 1 CHR dengan overlay `qcow2`), QMP client, serial UNIX socket.
* Implementasi `netlink` (`bridge`, `tap`, `veth`) dan `tc` (`tbf`/`netem`).


2. **Phase 2 — WebUI & React Flow (Vite):**
* Setup auth single-workspace, kanvas React Flow dengan Custom Node/Edge, cabling `New cable network`, dan panel inspector + `xterm.js` TTY.


3. **Phase 3 — Hardware Profiles, Wizard & Media:**
* Lock port budget (`router`/`switch`/`laptop`/`pc`/`server`/`custom`), combo mutual exclusion, Machine Wizard (Alpine config drive), passive nodes (`htb`, `dsl`), dan indikator LOS/flapping.


4. **Phase 4 — UX Polish & Portability:**
* Selection bar `As selection (N)`, Excalidraw shapes/racks, guided tour 7 langkah, serta export/import `.caeliaboard` dan `.key.caeliaboard` (`age`).
