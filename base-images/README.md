# Base Images

Image contoh bawaan varian Docker **full** (`docker/Dockerfile` target `full`)
disalin dari folder ini saat build. Varian **clean** tidak membawa folder ini.

Unduh dari sumber resmi dan verifikasi sha256 sebelum dipakai, contoh:

- **Alpine Linux (virt) x86_64** — https://dl-cdn.alpinelinux.org/alpine/ (compute/machine, switch managed via OpenWrt)
- **MikroTik CHR x86** — https://mikrotik.com/download/chr (router; level *free* membatasi upload per interface ke 1 Mbps)
- **OpenWrt x86-64** — https://downloads.openwrt.org/releases/ (router & switch managed)

Hasil akhir di folder ini (read-only saat runtime, overlay dibuat per node):

```text
base-images/
├── alpine-virt.qcow2
├── chr.qcow2
└── openwrt.qcow2
```

> Catatan: SwOS tidak memiliki image VM resmi dari MikroTik. Untuk node
> switch managed bawaan dipakai OpenWrt/Alpine; image SwOS pihak ketiga
> hanya lewat impor manual oleh pengguna.
