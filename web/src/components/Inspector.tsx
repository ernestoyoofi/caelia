import { useState } from "react";
import { Button, Chip, Input, Label, TextField } from "@heroui/react";
import CirclePlay from "@gravity-ui/icons/CirclePlay";
import CirclePause from "@gravity-ui/icons/CirclePause";
import TrashBin from "@gravity-ui/icons/TrashBin";
import Copy from "@gravity-ui/icons/Copy";
import Xmark from "@gravity-ui/icons/Xmark";
import { api } from "../api";
import { useStore, nodeByUid, linkById } from "../store";
import { stateColor } from "./NodeCard";
import type { Link } from "../types";

function fmtBytes(n?: number): string {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB"];
  let v = n, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(1)} ${u[i]}`;
}

export function Inspector({ onChanged }: { onChanged: () => Promise<void> }) {
  const ws = useStore((s) => s.workspace);
  const selectedUid = useStore((s) => s.selectedUid);
  const selectedLinkId = useStore((s) => s.selectedLinkId);
  const open = useStore((s) => s.inspectorOpen);
  const pending = useStore((s) => s.pendingCable);
  const setPending = useStore((s) => s.setPendingCable);
  const setConsoleUid = useStore((s) => s.setConsoleUid);
  const selectNode = useStore((s) => s.selectNode);
  const selectLink = useStore((s) => s.selectLink);
  const toast = useStore((s) => s.toast);
  const telemetry = useStore((s) => s.telemetry);
  const [tab, setTab] = useState<"overview" | "cabling">("overview");
  const [name, setName] = useState("");
  const [customOpts, setCustomOpts] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  if (!open) return null;
  const link = selectedLinkId ? linkById(ws, selectedLinkId) : undefined;
  const node = selectedUid ? nodeByUid(ws, selectedUid) : undefined;

  const close = () => { selectNode(null); selectLink(null); };

  if (link && !node) {
    return <LinkInspector link={link} onClose={close} onChanged={onChanged} />;
  }
  if (!node) {
    return (
      <aside className="fixed right-3 top-16 z-30 w-[360px] max-w-[92vw] rounded-2xl bg-white p-4 shadow-xl">
        <p className="text-sm text-neutral-500">Tidak ada node terpilih. Klik node untuk membuka detailnya.</p>
        <Button className="mt-3" variant="secondary" size="sm" onPress={close}>Tutup</Button>
      </aside>
    );
  }

  const isVM = node.type !== "passive" && !(node.type === "switch" && node.subtype === "unmanaged");
  const on = node.observed_state === "running";
  const tel = telemetry[node.uid];
  const linkedPort = (pid: string) =>
    ws?.links.find(
      (l) =>
        (l.source.node_id === node.uid && l.source.port_id === pid) ||
        (l.target.node_id === node.uid && l.target.port_id === pid),
    );
  const peerOf = (pid: string) => {
    const l = linkedPort(pid);
    if (!l) return null;
    const other = l.source.node_id === node.uid ? l.target : l.source;
    const otherNode = ws?.nodes.find((n) => n.uid === other.node_id);
    const otherPort = otherNode?.ports.find((p) => p.port_id === other.port_id);
    return { link: l, node: otherNode, port: otherPort };
  };

  const act = async (fn: () => Promise<unknown>, okMsg?: string) => {
    try {
      await fn();
      if (okMsg) toast(okMsg, "success");
      await onChanged();
    } catch (e: any) {
      toast(e.message ?? String(e), "error");
    }
  };

  const connectHere = async (portId: string) => {
    if (!pending) return;
    try {
      await api.createLink({
        source: { node_id: pending.fromUid, port_id: pending.fromPort },
        target: { node_id: node.uid, port_id: portId },
        media: { profile: "cat6-1g", rate_mbps: 1000, tx_dbm: 0, rx_dbm: 0, loss_db: 0, rx_sensitivity_dbm: -24, flapping: false },
      });
      toast("Kabel terhubung", "success");
      setPending(null);
      await onChanged();
    } catch (e: any) {
      toast(e.message, "error");
    }
  };

  return (
    <aside className="fixed right-3 top-16 z-30 flex max-h-[calc(100vh-6rem)] w-[380px] max-w-[94vw] flex-col rounded-2xl bg-white shadow-xl" aria-label={`Detail ${node.name}`}>
      <div className="flex items-start gap-2 border-b border-neutral-100 px-4 pb-3 pt-4">
        <div className="min-w-0 flex-1">
          <input
            aria-label="Nama node"
            className="w-full bg-transparent text-[15px] font-semibold outline-none"
            value={name || node.name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => {
              if (name && name !== node.name) void act(() => api.patchNode(node.uid, { name }), "Nama diperbarui");
              setName("");
            }}
          />
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-neutral-500">
            <span>{node.profile}</span>
            <span aria-hidden>·</span>
            <span className="mono">{node.uid.slice(0, 13)}…</span>
            <button
              type="button"
              aria-label="Salin UID"
              className="cursor-pointer rounded p-0.5 hover:bg-neutral-100"
              onClick={async () => { await navigator.clipboard.writeText(node.uid); toast("UID disalin", "success"); }}
            >
              <Copy className="size-3.5" />
            </button>
            {node.locked ? <Chip size="sm" variant="soft">hw locked</Chip> : null}
            {node.type === "custom" ? <Chip size="sm" variant="soft" color="warning">custom / non-hw</Chip> : null}
          </div>
        </div>
        <button type="button" aria-label="Tutup inspector" className="cursor-pointer rounded-md p-1 hover:bg-neutral-100" onClick={close}>
          <Xmark className="size-4" />
        </button>
      </div>

      <div className="px-4 pt-3">
        {isVM ? (
          <Button className="w-full" onPress={() => setConsoleUid(node.uid)}>
            Open Console Node
          </Button>
        ) : null}
        <div className="mt-2 flex gap-2">
          {node.type === "passive" ? (
            <Button size="sm" variant="secondary" className="flex-1" onPress={() => void act(() => api.patchNode(node.uid, { power: node.power === "off" ? "on" : "off" }))}>
              {node.power === "off" ? "Power On" : "Power Off"}
            </Button>
          ) : (
            <>
              <Button size="sm" className="flex-1" isDisabled={on} onPress={() => void act(() => api.power(node.uid, "start"), `${node.name} dinyalakan`)}>
                <CirclePlay className="size-4" /> Start
              </Button>
              <Button size="sm" variant="secondary" className="flex-1" isDisabled={!on} onPress={() => void act(() => api.power(node.uid, "shutdown"), `${node.name} dimatikan`)}>
                <CirclePause className="size-4" /> Shutdown
              </Button>
              <Button size="sm" variant="tertiary" isDisabled={!on} onPress={() => void act(() => api.power(node.uid, "force_off"), `${node.name} dipaksa mati`)}>Force Off</Button>
            </>
          )}
        </div>
        <div className="mt-3 flex gap-1" role="tablist" aria-label="Tab inspector">
          {(["overview", "cabling"] as const).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              type="button"
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-[13px] ${tab === t ? "bg-neutral-900 text-white" : "bg-neutral-100 text-neutral-600 hover:bg-neutral-200"}`}
              onClick={() => setTab(t)}
            >
              {t === "overview" ? "Overview" : "Cabling"}
            </button>
          ))}
        </div>
      </div>

      <div className="scroll-thin overflow-y-auto px-4 py-3">
        {tab === "overview" ? (
          <div className="space-y-3 text-[13px]">
            <KV k="Status" v={`${node.observed_state} (desired ${node.desired_power})`} />
            <KV k="Tipe" v={`${node.type}${node.subtype ? " / " + node.subtype : ""}`} />
            <KV k="Firmware / Machine" v={`${node.firmware} · ${node.machine}`} />
            {isVM ? <KV k="CPU / RAM" v={`${node.cpu} vCPU · ${node.ram_mb} MB${node.locked ? " (template)" : ""}`} /> : null}
            {node.image ? <KV k="Base image" v={node.image} /> : null}
            {tel && on ? (
              <>
                <KV k="RAM host" v={`${tel.ram_mb} MB`} />
                <KV k="RX / TX tap" v={`${fmtBytes(tel.rx_bytes)} / ${fmtBytes(tel.tx_bytes)}`} />
                <KV k="Guest agent" v={tel.guest_agent ? "terdeteksi" : "tidak ada (telemetri host)"} />
                <KV k="Uptime" v={`${tel.uptime_sec} dtk`} />
              </>
            ) : null}
            {node.type === "passive" ? (
              <div>
                <label className="mb-1 block text-[12px] text-neutral-500" htmlFor="media-profile">Profil media</label>
                <select
                  id="media-profile"
                  className="w-full cursor-pointer rounded-lg border border-neutral-200 px-2 py-1.5"
                  value={node.media_profile ?? "cat6-1g"}
                  onChange={(e) => void act(() => api.patchNode(node.uid, { media_profile: e.target.value }), "Media diperbarui")}
                >
                  <option value="cat5-100m">Cat5 · 100M</option>
                  <option value="cat5e-1g">Cat5e · 1G</option>
                  <option value="cat6-1g">Cat6 · 1G</option>
                  <option value="cat6a-10g">Cat6A · 10G</option>
                  <option value="sfp-1g">SFP-1G (fiber)</option>
                  <option value="sfp+-10g-lr">SFP+-10G LR (fiber)</option>
                  <option value="dsl-asym">DSL asimetris</option>
                  <option value="cable-asym">Cable asimetris</option>
                </select>
              </div>
            ) : null}
            {isVM ? (
              <div>
                <label className="mb-1 block text-[12px] text-neutral-500" htmlFor="qemu-opts">
                  Custom QEMU options {node.type === "custom" ? "(bebas, termasuk ethernet manual)" : "(area ethernet dikelola Caelia)"}
                </label>
                <textarea
                  id="qemu-opts"
                  className="mono w-full rounded-lg border border-neutral-200 px-2 py-1.5 text-[12px]"
                  rows={3}
                  placeholder={node.type === "custom" ? "-netdev user,id=n0 -device virtio-net-pci,netdev=n0" : "-cpu host -device virtio-serial-pci,id=ser0"}
                  value={customOpts ?? node.custom_qemu_opts ?? ""}
                  onChange={(e) => setCustomOpts(e.target.value)}
                />
                <Button size="sm" variant="secondary" className="mt-1.5" onPress={() => void act(() => api.patchNode(node.uid, { custom_qemu_opts: customOpts ?? "" }), "Opsi QEMU disimpan")}>
                  Simpan opsi
                </Button>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2 border-t border-neutral-100 pt-3">
              <Button size="sm" variant="secondary" onPress={() => void act(async () => { await api.duplicateNode(node.uid); }, "Node diduplikasi")}>Duplicate</Button>
              {isVM ? <Button size="sm" variant="secondary" isDisabled={on} onPress={() => void act(() => api.resetDisk(node.uid), "Disk direset ke base image")}>Reset Disk to Base</Button> : null}
              {node.type === "compute" && (node.subtype === "pc" || node.subtype === "server") ? (
                <Button size="sm" variant="secondary" isDisabled={on} onPress={() => void act(() => api.addPort(node.uid, "pcie_nic"), "NIC PCIe ditambah")}>Add PCIe NIC</Button>
              ) : null}
              {node.type === "custom" ? (
                <Button size="sm" variant="secondary" isDisabled={on} onPress={() => void act(() => api.addPort(node.uid, "custom"), "Port ditambah")}>Add Port</Button>
              ) : null}
            </div>
            <div className="border-t border-neutral-100 pt-3">
              {confirmDelete ? (
                <div className="rounded-lg bg-red-50 p-3">
                  <p className="text-[13px] text-red-800">Hapus node ini saja? Node kembar tidak ikut terhapus. Tindakan ini juga menghapus overlay disknya.</p>
                  <div className="mt-2 flex gap-2">
                    <Button size="sm" variant="danger" onPress={() => void act(async () => { await api.deleteNode(node.uid); close(); }, "Node dihapus")}>Ya, hapus</Button>
                    <Button size="sm" variant="secondary" onPress={() => setConfirmDelete(false)}>Batal</Button>
                  </div>
                </div>
              ) : (
                <Button size="sm" variant="tertiary" className="text-red-600" isDisabled={on} onPress={() => setConfirmDelete(true)}>
                  <TrashBin className="size-4" /> Delete node
                </Button>
              )}
              {on ? <p className="mt-1 text-[12px] text-neutral-400">Matikan node dulu untuk menghapusnya.</p> : null}
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {pending && pending.fromUid !== node.uid ? (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-[12px] text-amber-800">
                Pilih port di node ini untuk menyelesaikan kabel dari node sebelumnya.
              </p>
            ) : null}
            {node.ports.length === 0 ? (
              <p className="text-[13px] text-neutral-500">Node ini belum punya port. Untuk Custom Node, atur ethernet lewat custom QEMU options atau Add Port.</p>
            ) : null}
            {node.ports.map((p) => {
              const peer = peerOf(p.port_id);
              return (
                <div key={p.port_id} className="rounded-xl bg-neutral-50 p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-semibold">{p.ui_label}</span>
                    <Chip size="sm" variant="soft">{p.kind}</Chip>
                  </div>
                  <dl className="mt-1.5 space-y-0.5 text-[12px] text-neutral-600">
                    <div className="flex justify-between"><dt>Guest</dt><dd className="mono">{p.guest_iface} (as virtual)</dd></div>
                    {p.mac ? <div className="flex justify-between"><dt>MAC</dt><dd className="mono">{p.mac}</dd></div> : null}
                    <div className="flex justify-between"><dt>PCI</dt><dd className="mono">{p.pci_addr}</dd></div>
                    {p.host_if ? <div className="flex justify-between"><dt>host_if</dt><dd className="mono">{p.host_if}</dd></div> : null}
                    {p.kind === "combo" ? <div className="flex justify-between"><dt>Sisi aktif</dt><dd>{p.active_socket ?? "belum dipilih"}</dd></div> : null}
                  </dl>
                  <div className="mt-2">
                    {peer ? (
                      <span className="text-[12px] text-neutral-600">
                        Terhubung ke <b>{peer.node?.name}</b> ({peer.port?.ui_label}) · {peer.link.state}
                      </span>
                    ) : pending && pending.fromUid !== node.uid ? (
                      <Button size="sm" onPress={() => void connectHere(p.port_id)}>Connect here</Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={() => {
                          setPending({ fromUid: node.uid, fromPort: p.port_id });
                          toast(`Pilih node tujuan untuk ${p.ui_label}, lalu klik Connect here pada port tujuannya.`);
                        }}
                      >
                        New cable network {p.ui_label}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}

function KV({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between rounded-lg bg-neutral-50 px-3 py-1.5">
      <span className="text-neutral-500">{k}</span>
      <span className="font-medium">{v}</span>
    </div>
  );
}

function LinkInspector({ link, onClose, onChanged }: { link: Link; onClose: () => void; onChanged: () => Promise<void> }) {
  const ws = useStore((s) => s.workspace);
  const toast = useStore((s) => s.toast);
  const src = ws?.nodes.find((n) => n.uid === link.source.node_id);
  const dst = ws?.nodes.find((n) => n.uid === link.target.node_id);
  const srcPort = src?.ports.find((p) => p.port_id === link.source.port_id);
  const dstPort = dst?.ports.find((p) => p.port_id === link.target.port_id);
  const [media, setMedia] = useState<Link["media"]>(link.media);
  const margin = (media.rx_dbm || media.tx_dbm - media.loss_db || 0) - (media.rx_sensitivity_dbm || -24);

  const save = async () => {
    try {
      await api.patchLink(link.id, { media });
      toast("Media link diperbarui", "success");
      await onChanged();
    } catch (e: any) {
      toast(e.message, "error");
    }
  };

  return (
    <aside className="fixed right-3 top-16 z-30 flex max-h-[calc(100vh-6rem)] w-[380px] max-w-[94vw] flex-col rounded-2xl bg-white shadow-xl" aria-label="Detail kabel">
      <div className="flex items-start gap-2 border-b border-neutral-100 px-4 pb-3 pt-4">
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-semibold">
            {src?.name} <span className="text-neutral-400">({srcPort?.ui_label})</span> ↔ {dst?.name} <span className="text-neutral-400">({dstPort?.ui_label})</span>
          </p>
          <p className="mt-0.5 text-[11px]" style={{ color: stateColor(link.state) }}>● {link.state}</p>
        </div>
        <button type="button" aria-label="Tutup inspector kabel" className="cursor-pointer rounded-md p-1 hover:bg-neutral-100" onClick={onClose}>
          <Xmark className="size-4" />
        </button>
      </div>
      <div className="scroll-thin space-y-3 overflow-y-auto px-4 py-3 text-[13px]">
        <label className="block">
          <span className="mb-1 block text-[12px] text-neutral-500">Profil media / kabel</span>
          <select className="w-full cursor-pointer rounded-lg border border-neutral-200 px-2 py-1.5" value={media.profile} onChange={(e) => setMedia({ ...media, profile: e.target.value })}>
            <option value="cat5-100m">Cat5 · 100M</option>
            <option value="cat5e-1g">Cat5e · 1G</option>
            <option value="cat6-1g">Cat6 · 1G</option>
            <option value="cat6a-10g">Cat6A · 10G</option>
            <option value="cat7-10g">Cat7 · 10G</option>
            <option value="sfp-1g">SFP-1G</option>
            <option value="sfp+-10g-lr">SFP+-10G LR</option>
            <option value="double-sfp">Double SFP</option>
          </select>
        </label>
        <NumField label="Rate (Mbps)" value={media.rate_mbps} onChange={(v) => setMedia({ ...media, rate_mbps: v })} />
        <NumField label="Tx (dBm)" step="0.1" value={media.tx_dbm} onChange={(v) => setMedia({ ...media, tx_dbm: v })} />
        <NumField label="Rx (dBm)" step="0.1" value={media.rx_dbm} onChange={(v) => setMedia({ ...media, rx_dbm: v })} />
        <NumField label="Loss (dB)" step="0.1" value={media.loss_db} onChange={(v) => setMedia({ ...media, loss_db: v })} />
        <NumField label="Sensitivitas penerima (dBm)" step="0.1" value={media.rx_sensitivity_dbm} onChange={(v) => setMedia({ ...media, rx_sensitivity_dbm: v })} />
        <NumField label="Delay (ms, netem)" value={media.delay_ms ?? 0} onChange={(v) => setMedia({ ...media, delay_ms: v })} />
        <NumField label="Loss paksa (%)" step="0.1" value={media.loss_pct ?? 0} onChange={(v) => setMedia({ ...media, loss_pct: v })} />
        <p className="rounded-lg bg-neutral-50 px-3 py-2 text-[12px] text-neutral-600">
          Margin optik: <b style={{ color: margin < 0 ? "#c0392b" : margin < 3 ? "#d97706" : "#1a7f37" }}>{margin.toFixed(1)} dB</b>.
          {" "}Di bawah 0 dB link menjadi LOS/flapping, di bawah 3 dB muncul packet loss bertahap pada segmen medianya.
        </p>
        <label className="flex cursor-pointer items-center justify-between rounded-lg bg-neutral-50 px-3 py-2">
          <span>Flapping</span>
          <input type="checkbox" className="size-4 cursor-pointer accent-neutral-900" checked={media.flapping} onChange={(e) => setMedia({ ...media, flapping: e.target.checked })} />
        </label>
        <div className="flex gap-2">
          <Button size="sm" className="flex-1" onPress={() => void save()}>Simpan media</Button>
          <Button
            size="sm"
            variant="tertiary"
            className="text-red-600"
            onPress={async () => {
              try {
                await api.deleteLink(link.id);
                toast("Kabel dilepas", "success");
                onClose();
                await onChanged();
              } catch (e: any) { toast(e.message, "error"); }
            }}
          >
            <TrashBin className="size-4" /> Putuskan kabel
          </Button>
        </div>
        <TextField aria-label="Vendor SFP" className="hidden">
          <Label>Vendor</Label>
          <Input value={media.vendor ?? ""} onChange={(e) => setMedia({ ...media, vendor: (e.target as HTMLInputElement).value })} placeholder="Vendor SFP (opsional)" />
        </TextField>
      </div>
    </aside>
  );
}

function NumField({ label, value, onChange, step }: { label: string; value: number; onChange: (v: number) => void; step?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] text-neutral-500">{label}</span>
      <input
        type="number"
        step={step ?? "1"}
        className="w-full rounded-lg border border-neutral-200 px-2 py-1.5"
        value={Number.isFinite(value) ? value : 0}
        onChange={(e) => onChange(parseFloat(e.target.value) || 0)}
      />
    </label>
  );
}
