# DESIGN — Caelia Canvas & Node

> Referensi visual: node card terang di atas kanvas abu muda ber-dot grid, edge bezier dengan endpoint dot — diadaptasi dari pola workflow-card (header ikon+judul+`...`, baris label↔nilai, footer status/duration) menjadi node jaringan Caelia.
>
> Stack UI: Vite + React 19 + TypeScript + Tailwind CSS v4 + HeroUI v3 + @gravity-ui/icons (utama) + react-icons (brand/distro). Toolchain: Bun.

## 0. Layout v2 (current)

- **Canvas is the whole app.** No header bar, no React Flow `<Controls>` (no +/−/fit/lock cluster). The workspace fills the viewport; a small minimap stays bottom-right.
- **Floating actions:** top-left `New Node` (primary) and `Config`; top-right a circular theme toggle (light/dark) and red `Logout`.
- **Config** opens a sheet sliding in from the right (spring animation): export/import archives, base-image upload/list/delete, and the Caelia folders on the host with sizes.
- **Empty workspace:** only a dashed square with a `+` and the text "Get started with new node" centered on the clean dot canvas. Clicking it opens the New Node flow.
- **New Node flow** (animated steps, not a plain popup): *Which do you want?* (Router / Switch / Machine / Custom) → hardware type list (or custom config mode: blank / manual / from template) → review summary with optional Machine Wizard → Create.
- **Node details** open as a single-scroll right panel: console button first ("Open Console Machine"), then resource metrics with graphs (CPU, memory, network; history kept for the last 5 minutes), hardware rows, base image, ports/cabling with MAC/PCI/host_if, settings, actions.
- **Login / Setup** screens: centered rounded card with a dashed-circle logo mark, AG-title, quiet inputs, and one black pill primary button.
- **Typography:** Geist Sans everywhere, Geist Mono for numbers/IDs. **Language:** all UI workflow text in English.
- **Motion:** framer-motion for panel/sheet/step transitions, node entrance, toasts, and the empty-state affordance. Motion communicates state changes only and honors `prefers-reduced-motion` in CSS.

## 1. Prinsip

1. **Canvas tenang, node informatif.** Kanvas tidak ramai; detail teknis (MAC, PCI, `guest_iface`, host_if) hanya muncul di Inspector saat node diklik.
2. **Satu klik = detail.** Klik node (tanpa drag) membuka Inspector node tersebut. Drag tetap untuk memindahkan posisi.
3. **Compact di kanvas, lengkap di luar kanvas.** Node hanya menampilkan ringkasan; tidak ada teks kecil teknis di kanvas selain label port ringkas (`sfp1`, `eth0`).
4. **Identitas kuat.** Setiap node punya UID immutable, terpisah dari nama tampilan.

## 2. Kanvas

- Latar: abu sangat muda (`#eeeeee`–`#f2f2f2`) dengan **dot grid** halus jarak ~24px, warna dot kontras rendah.
- Zoom & pan ala React Flow; minimap kecil opsional di pojok (fade saat idle).
- Batas kanvas tidak dikunci; posisi node tersimpan di SQLite (`position.x/y`) dan tidak pernah me-restart VM.
- **2D adalah editor utama dan wajib selesai dulu.** Mode 3D (Three.js via `@react-three/fiber` v9) adalah renderer alternatif dari graf yang sama — preview + orbit + klik node; editing 3D hanya eksperimen opsional setelah 2D stabil. Tidak ada pemaksaan 3D.

## 3. Anatomi Node Card

Kartu putih, radius ~14px, bayangan sangat halus, lebar default ~230px (dapat melebar untuk node banyak port, maks ~300px).

```text
┌────────────────────────────────────┐
│ [icon] RB951Ui - Node1          …  │  ← header: ikon tipe, judul, menu
│ ┌────────────────────────────────┐ │
│ │ Profile        RB951Ui-5ac2nd  │ │  ← baris label ↔ nilai (pill abu muda)
│ │ CPU / RAM      1 · 256 MB      │ │
│ │ Ports          5 (2 connected) │ │
│ │ Link           ether1 → n-…    │ │
│ └────────────────────────────────┘ │
│ ● Running · up 02:14:33      [⏻]  │  ← footer: status + power
└────────────────────────────────────┘
```

- **Header:** ikon sesuai tipe (router/switch/compute/passive/custom) + judul `RB951Ui - Node1` + tombol `...` (menu: Rename, Open Console, Start/Shutdown, Duplicate, Delete, Copy UID). Status dot kecil di dekat ikon: hijau `running`, abu `stopped`, kuning `starting/stopping/flapping`, merah `crashed/LOS`, biru `frozen (export)`.
- **Body:** maksimal 3–4 baris ringkasan yang relevan per tipe:
  - VM node: profile, CPU/RAM, jumlah port terhubung.
  - Passive node: media profile, redaman terakhir (`rx_dbm`), status (`LOS`/normal/flapping).
  - Baris berupa pill abu muda (`#f4f4f4`) dengan label kiri abu-abu dan nilai kanan rata-tekan — sama seperti referensi.
- **Footer:** status power + indikator ringkas (uptime, atau `—` bila mati). Tombol power cepat opsional di node yang sedang dipilih.
- **Terpilih:** outline hitam tipis 1.5px (bukan glow) agar tetap minimalis.

## 4. Penamaan & UID

- Format nama default: `<Profil> - Node<N>`, N adalah nomor urut per profil yang sedang ada (`RB951Ui - Node1`, `RB951Ui - Node2`, …). Counter tidak memakai ulang nomor node yang masih ada; setelah rename bebas, counter tetap berjalan dari jumlah pembuatan.
- **Rename** bebas (klik judul di Inspector atau menu `...`), disimpan sebagai `name`. Nama boleh sama persis antar-node — bukan kunci.
- **UID:** UUIDv7 immutable, dibuat backend saat node dibuat, tidak pernah berubah (rename, rewire, replace image, import/export mempertahankan UID dari arsip; import ke workspace yang sudah berisi node dengan UID sama ditolak/diganti dengan konfirmasi).
- UID ditampilkan kecil monospace di Inspector + menu `...` → "Copy UID", mis. `node_01k…` (prefix 8 char saja di UI).
- **Semua relasi memakai UID:** links (source/target), rack membership, overlay disk (`<uid>-disk0.qcow2`), tap host (`tap-<uid8>-p<port>`), QMP/serial socket path. Tidak ada relasi yang memakai nama.
- **Hapus node = hapus satu UID:** cascade hanya ke port, link, overlay, dan tap milik UID itu. Node kembar (profil & nama sama) tidak tersentuh. Hapus selalu konfirmasi, dan node `running` wajib shutdown/force-off eksplisit lebih dulu.

## 5. Port & Edge (Kabel)

- Port digambarkan sebagai **handle dot** di sisi kartu (tepi kanan/kiri, atau bawah untuk node banyak port). Dot mengikuti gaya referensi: lingkaran kecil dengan ring hitam.
- Handle selalu terlihat dalam ukuran kecil; saat hover/terpilih, handle membesar dan menampilkan label ringkas (`ether1`, `sfp1`, `eno2`). Port tanpa kabel: dot abu; terhubung: dot hitam; combo terpakai satu sisi (`sfp` aktif) mengunci sisi RJ45.
- **Edge** bezier halus hitam 1.5px. Warna status: hitam = up, abu putus-putus = down, kuning = degraded (loss/redaman menipis), merah = LOS/flapping. Arah aliran tidak digambar panah (PtP).
- Klik kabel → Inspector link: media profile, redaman (`tx/rx/loss_dbm`), rate, flapping toggle, dan tombol Putuskan/Pindah Kabel.
- Membuat kabel: drag dari handle ke handle, atau dari Inspector → "New cable network".

## 6. Interaksi

| Aksi | Hasil |
|---|---|
| Klik node (tanpa drag) | Pilih node + buka Inspector (detail lengkap & Open Console Node) |
| Klik dua kali node | Buka Inspector + fokus/zoom ke node (tidak membuka console otomatis) |
| Drag node | Pindah posisi; posisi tersimpan (debounce), tidak memengaruhi VM |
| Klik `...` | Menu: Rename, Open Console, Power, Duplicate, Copy UID, Delete |
| Klik port yang dipilih | Detail port (`ui_label` as `guest_iface`, MAC, PCI, host_if) |
| Seleksi banyak node | Selection bar `As selection (N)` muncul (group-rack, power massal) |

## 7. Mode 3D (Opsional, Setelah 2D Stabil)

- Toggle tampilan 2D/3D di toolbar. Mode 3D me-render graf yang sama dari store yang sama memakai Three.js (`@react-three/fiber` v9 + `@react-three/drei` v10), di-lazy-load per chunk.
- Node digambar sebagai **kotak perangkat sederhana** sesuai jenisnya (router/switch/compute dibedakan), dengan lampu kecil penanda status/port. **Rack** digambar sebagai kotak besar mirip rak fisik berisi node di dalamnya; lampu berkedip mengikuti status.
- `z = 0` untuk semua node; node di dalam rack mengikuti level/tinggi rack-nya.
- Kemampuan minimal 3D: orbit/pan/zoom, klik node → Inspector yang sama. Editing penuh 3D (drag & wiring di ruang 3D) bukan keharusan dan tidak boleh mengorbankan editor 2D.
- Fallback: bila WebGL tidak tersedia, tampilkan pesan dan kembali ke 2D.

## 8. Varian Node

- **VMNode** (router/switch managed/compute/custom): header ikon tipe, badge kecil profil, footer power. Custom node diberi badge `custom` agar jelas aturannya bebas.
- **PassiveNode** (HTB/DSL/cable-modem/unmanaged-switch): tanpa CPU/RAM; body menampilkan media & redaman; pasangan HTB A↔B dihubungkan segmen fiber yang membawa profil redaman.
- **RackGroupNode**: kotak grup ala Excalidraw (judul dapat di-rename), node di dalamnya tetap node biasa dengan posisinya sendiri.
- **Shape/Text**: anotasi bebas, tanpa handle port.

## 9. Tipografi & Warna

- Font UI: Inter/system-ui; angka monospace untuk telemetri/MAC/UID.
- Palet monokrom terang: kanvas `#eeeeee`, kartu `#ffffff`, pill `#f4f4f4`, teks `#111111`, teks sekunder `#8a8a8a`, aksen status saja yang berwarna.
- Tidak ada gradien; bayangan kartu satu lapis sangat halus. Semua status warna juga selalu didampingi teks (tidak warna-saja) untuk aksesibilitas.

## 10. Pseudocode Komponen (React Flow)

```text
VMNode({ data })        → header(icon, title=data.name, menu) + rows(profile, cpu/ram, ports) + footer(status, power)
PassiveNode({ data })   → header(icon, title, menu) + rows(media, rx_dbm, state) + footer(link state)
LinkEdge({ data })      → bezier, color by data.state, label=start/end port saat hover/selected
```

`data` selalu memuat `uid` sebagai key identitas; perubahan nama/posisi hanya meng-update field tampilan, tidak pernah key.
