# ARCHITECTURE — Caelia

Arsitektur teknis **Caelia** untuk single-workspace QEMU network lab dengan backend **Golang**, frontend **Vite + React Flow**, serta format arsip `.caeliaboard` / `.key.caeliaboard`.

> **Keputusan final terkunci** ada di `PRD.md` §0 (stack: TypeScript + React 19 + Tailwind v4 + HeroUI v3 + Bun; WebSocket: `coder/websocket`; Argon2id + JWT 1 minggu yang dapat di-revoke; reconciler dengan auto-restart maks 2×; export di-freeze dan disimpan di folder backup host; mode 3D opsional sebagai renderer alternatif dari graf React Flow yang sama). Dokumen ini adalah detail pendukungnya.

---

## 1. Gambaran Sistem

```text
+-------------------------------------------------------------------+
| Browser (Vite + React + React Flow + @xterm/xterm + Zustand)      |
+---------------------------------+---------------------------------+
                                  | REST (JSON / Multipart)
                                  | WS /api/ws/events & /api/ws/tty/:nodeId
+---------------------------------v---------------------------------+
| Caelia Backend (Golang)                                           |
|  +--------------+  +--------------+  +--------------------------+ |
|  | API & Auth   |  | Workspace &  |  | Archive Engine           | |
|  | (Single-user)|  | Validator    |  | (.tar.gz + filippo.io/age)| |
|  +------+-------+  +------+-------+  +------------+-------------+ |
|         |                 |                       |               |
|  +------v-----------------v-------+  +--------------v-------------+ |
|  | QEMU Controller                |  | Network & Media Plane      | |
|  | os/exec, qcow2 overlay, QMP,   |  | netlink, tap/veth, bridge, | |
|  | serial UNIX socket bridge      |  | tc (tbf/netem), flapper,   | |
|  |                                |  | brdgtun0 (WG), pub1 (NAT)  | |
|  +------+-----------------------+  +--------------+-------------+ |
+---------|------------------------------------------|--------------+
          |                                          |
+---------v------------------------------------------v--------------+
| Host / Docker Runtime (Linux + /dev/kvm + /dev/net/tun + wg)    |
|  qemu-system-x86_64 | br-sw-* | tap-* | wg-brdgtun0 | nftables   |
+-------------------------------------------------------------------+

```

---

## 2. Batas Tanggung Jawab (Separation of Concerns)

* **Canvas / Layout Layer (React Flow + SQLite):** Posisi node, `racks` (`rack-<uid>`), `shapes`, `texts`, status seleksi (`As selection (N)`), dan *tour progress*. Perubahan di layer ini tidak me-restart VM.
* **Port & Identity Layer (Strict Slot Binding):** `port_id`, `ui_label` (`sfp1`, `combo1`, `eth0`), `guest_iface` (`ether1`), `pci_addr` terkunci, dan `mac` slot. Pindah kabel hanya memindahkan koneksi `tap`/`veth` tanpa mengganti MAC slot. *Override* MAC hanya terjadi di dalam guest CHR.
* **Compute & Hypervisor Layer (QEMU + QMP):** 1 proses QEMU per node VM (`compute`, `router`, `switch` managed, `custom`), memakai *overlay* `qcow2` di atas *base image* *read-only*.
* **Data Plane & Impairment Layer (Host Linux):** `tap`/`veth` untuk P2P, Linux Bridge (`br-*`) untuk *unmanaged switch* (`eno0`–`eno3`), `tc` (`tbf`/`netem`) untuk *rate cap* & redaman, *flapping worker* untuk `LOS`/indikator mati-hidup, `pub1` (NAT *on-demand*), dan `brdgtun0` (WireGuard 2 IP: *client gateway* + *management*).

---

## 3. Komponen Backend (Golang)

| Package | Tanggung Jawab Utama |
| --- | --- |
| `internal/auth` | Validasi kredensial tunggal (`username`/`password`) dan sesi HTTP-only/WebSocket. |
| `internal/workspace` | CRUD workspace, state machine node (`created`, `booting`, `running`, `stopping`, `force_off`), persistensi SQLite (`modernc.org/sqlite`). |
| `internal/validator` | Pre-flight check `caelia-workspace.json`: skema, keunikan MAC, batas port `laptop`/`pc`/`server`/`router`/`switch`, *combo mutual exclusion*, `sha256` volume, anti *path traversal*, cek bentrok subnet. |
| `internal/qemu` | Builder argumen `qemu-system-x86_64` dengan PCI slot tetap, pembuatan *overlay* `qcow2`, *reset disk*, klien QMP (JSON-RPC via UNIX socket), *pipe* serial socket <-> WebSocket. |
| `internal/network` | Manajemen `bridge`/`tap`/`veth` via `vishvananda/netlink`, `tc` `tbf`/`netem`, *flapping goroutine*, *apply* `pub1` NAT, dan orkestrasi `brdgtun0` (chmod `0600`). |
| `internal/wizard` | Generate *config drive* (ISO/FAT) untuk `compute` Alpine (`username`, `password`, `dns_internal`, `dns_server`, IP per `port_id`). |
| `internal/archive` | Streaming `tar.gz` `.caeliaboard`, opsi *strip secrets*, enkripsi/dekripsi `age` (`.key.caeliaboard` + `.open.caeliaboard`) tanpa file perantara *plaintext*. |
| `internal/api` | Handler REST, batch power (`bypass_task_rules`, `bypass_lock_rules`), WebSocket `/api/ws/events` & `/api/ws/tty/:nodeId`. |

---

## 4. Komponen Frontend (Vite + React Flow)

* **Canvas (`components/canvas/`):**
* `VMNode`: menampilkan badge tipe/sub-model, status power, dan indikator `lock`/`non-hw`.
* `PassiveNode`: `htb`, `dsl-modem`, `cable-modem`, `unmanaged-switch` (`enoX`), lengkap dengan indikator `LOS`/`flapping`.
* `RackGroupNode` & `ShapeNode`/`TextNode`: grup rack dan anotasi ala Excalidraw.
* `LinkEdge`: label ringkas (`sfp1`, `eth0`) + warna/status link.


* **Selection Bar (`components/selection/`):** Muncul saat `N >= 1` (`As selection (N)`), mendukung `Group to rack`, `Ungroup from rack`, `Rename rack`, `Turn on all`, `Shutdown all`, dan `Turn off all (force)` dengan konfirmasi ekstra.
* **Inspector (`components/inspector/`):** Telemetri CPU/RAM/Net, tombol **Open Console Node** di paling atas, daftar port + **New cable network**, detail `ui_label` as `guest_iface`, dan **Reset Disk to Base**.
* **TTY (`components/terminal/`):** `@xterm/xterm` terhubung ke `/api/ws/tty/:nodeId`.
* **Onboarding Tour (`components/tour/`):** 7 langkah *skippable* untuk 2 `compute`, wiring, TTY, IP statis, dan `ping`.

---

## 5. Alur Eksekusi Kritis

### 5.1 Boot & Wiring Node

1. Validasi *chassis/port budget* & alokasikan `mac` + `pci_addr` deterministik.
2. Buat *overlay* `qcow2` (dan *config drive* jika `compute` memakai Machine Wizard).
3. Buat `tap` di host (mode `0600`/owner sesuai runtime) dan pasang `tc` awal sesuai profil media/redaman.
4. Spawn `qemu-system-x86_64`, sambungkan QMP socket & serial socket, lalu *broadcast* telemetri ke `/api/ws/events`.

### 5.2 Rewire & Flapping

* Pindah kabel antar-port memutus *peer* lama di `bridge`/`veth` dan menyambungkan ke target baru; `mac` slot dan `pci_addr` tidak disentuh.
* *Flapping worker* menjalankan siklus *state* per `link_id` (`down`/`up` + `netem` saat `LOS`/redaman melampaui ambang) dan mengirim *delta event* ke WebSocket.

### 5.3 Import `.caeliaboard` & `.key.caeliaboard`

1. Jika header `age-encryption.org/v1` terdeteksi, minta `.open.caeliaboard` lalu dekripsi *stream* `age` -> `gzip` -> `tar` ke staging dir.
2. Jalankan `internal/validator` (termasuk cek `..`/symlink dan `sha256` di `volumes/`).
3. Terapkan `bridge-tunnel/` (`brdgtun0`), `pub1`, dan `tc` *last attenuation*.
4. Jalankan *boot* berurutan untuk node dengan `desired_state.is_on == true`.

---

## 6. Runtime & Keamanan (Docker & Host)

* **Privilege minimal di Docker:** `--cap-add=NET_ADMIN`, `--device=/dev/kvm`, `--device=/dev/net/tun` (fallback ke `--privileged` hanya jika *kernel/sysctl* di host membatasi `netlink`/`wg`).
* **Isolasi file rahasia:** Direktori `bridge-tunnel/` dan kunci `.open.caeliaboard` wajib `0600`; tolak *symlink* dan *path traversal* saat ekstrak arsip.
* **Konflik jaringan:** Cek tumpang tindih *subnet* `10.16.20.0/24` (`brdgtun0`), *management subnet*, dan `pub1` sebelum *apply*.

```
