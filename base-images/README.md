# Base Images

Example images bundled into the **full** Docker variant (`docker/Dockerfile`
target `full`) are copied from this folder at build time. The **clean**
variant ships without this folder.

Download from the official sources and verify sha256 before use, for example:

- **Alpine Linux (virt) x86_64** - https://dl-cdn.alpinelinux.org/alpine/ (compute machines, managed switches via OpenWrt)
- **MikroTik CHR x86** - https://mikrotik.com/download/chr (routers; the *free* level caps upload per interface at 1 Mbps)
- **OpenWrt x86-64** - https://downloads.openwrt.org/releases/ (routers and managed switches)

Final layout in this folder (read-only at runtime, each node gets its own overlay):

```text
base-images/
|-- alpine-virt.qcow2
|-- chr.qcow2
|-- openwrt.qcow2
```

> Note: SwOS has no official VM image from MikroTik. Managed-switch nodes
> ship with OpenWrt/Alpine by default; third-party SwOS images are imported
> manually by the user.
