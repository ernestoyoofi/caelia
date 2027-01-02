import { useEffect, useRef, useState } from "react";
import { AnimatePresence, Reorder, motion } from "framer-motion";
import { Button, Checkbox, Chip, Label, ListBox, Select } from "@heroui/react";
import CirclePlay from "@gravity-ui/icons/CirclePlay";
import CirclePause from "@gravity-ui/icons/CirclePause";
import TrashBin from "@gravity-ui/icons/TrashBin";
import Copy from "@gravity-ui/icons/Copy";
import Xmark from "@gravity-ui/icons/Xmark";
import Lock from "@gravity-ui/icons/Lock";
import TerminalIcon from "@gravity-ui/icons/Terminal";
import { api } from "../api";
import { allowedMedia, mediaInfo, portSpeed } from "../cabling";
import { ConfirmModal, type ConfirmRequest } from "./Modals";
import { useStore, nodeByUid, linkById, type MetricPoint } from "../store";
import { stateColor } from "./NodeCard";
import type { Link } from "../types";

function useSheetResize(initial = 420) {
  const [width, setWidth] = useState(initial);
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    const move = (ev: PointerEvent) => {
      const next = Math.min(680, Math.max(340, startW + (startX - ev.clientX)));
      setWidth(next);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return { width, startResize };
}

function ResizeHandle({ onDown }: { onDown: (e: React.PointerEvent) => void }) {
  return (
    <div
      aria-hidden
      title="Drag to resize"
      onPointerDown={onDown}
      className="absolute left-0 top-0 z-10 h-full w-2 cursor-col-resize touch-none hover:bg-neutral-900/10 dark:hover:bg-white/10"
    />
  );
}

const MEDIA_OPTIONS: [string, string][] = [
  ["cat5-100m", "Cat5 · 100M"],
  ["cat5e-1g", "Cat5e · 1G"],
  ["cat6-1g", "Cat6 · 1G"],
  ["cat6a-10g", "Cat6A · 10G"],
  ["cat7-10g", "Cat7 · 10G"],
  ["sfp-1g", "SFP-1G (fiber)"],
  ["sfp+-10g-lr", "SFP+-10G LR (fiber)"],
  ["double-sfp", "Double SFP"],
  ["dsl-asym", "DSL asymmetric"],
  ["cable-asym", "Cable asymmetric"],
];

function fmtBytes(n?: number): string {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB"];
  let v = n, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(1)} ${u[i]}`;
}
function fmtRate(n: number): string { return `${fmtBytes(n)}/s`; }

function Sparkline({ values, color, height = 38 }: { values: number[]; color: string; height?: number }) {
  // Always render a chart: with no (or one) sample it stays a flat line and
  // the header indicator shows "-" with its unit (for example -MB).
  const vals = values.length === 0 ? [0, 0] : values.length === 1 ? [values[0], values[0]] : values;
  const max = Math.max(...vals, 1);
  const w = 100, h = 32;
  const pts = vals.map((v, i) => [((i / (vals.length - 1)) * w).toFixed(2), (h - 2 - (v / max) * (h - 5)).toFixed(2)] as const);
  const line = pts.map((p) => p.join(",")).join(" ");
  const area = `0,${h} ${line} ${w},${h}`;
  const last = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full" style={{ height }} aria-hidden>
      <polygon points={area} fill={color} opacity="0.12" />
      <polyline points={line} fill="none" stroke={color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
      <circle cx={last[0]} cy={last[1]} r="1.6" fill={color} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function MetricChart({ title, unit, points, pick, color, lastText }: {
  title: string; unit: string; points: MetricPoint[]; pick: (p: MetricPoint) => number; color: string; lastText: string;
}) {
  return (
    <div className="rounded-xl bg-neutral-50 p-2.5 dark:bg-neutral-800/60">
      <div className="mb-1 flex items-baseline justify-between">
        <span className="text-[11px] font-medium text-neutral-500">{title}</span>
        <span className="text-[12px] font-semibold">{lastText} <span className="font-normal text-neutral-400">{unit}</span></span>
      </div>
      <Sparkline values={points.map(pick)} color={color} />
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-2 mt-5 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">{children}</h3>;
}

export function Inspector({ onChanged }: { onChanged: () => Promise<void> }) {
  const ws = useStore((s) => s.workspace);
  const selectedUid = useStore((s) => s.selectedUid);
  const selectedLinkId = useStore((s) => s.selectedLinkId);
  const selectedShapeId = useStore((s) => s.selectedShapeId);
  const open = useStore((s) => s.inspectorOpen);
  const pending = useStore((s) => s.pendingCable);
  const setPending = useStore((s) => s.setPendingCable);
  const setConsoleUid = useStore((s) => s.setConsoleUid);
  const selectNode = useStore((s) => s.selectNode);
  const selectShape = useStore((s) => s.selectShape);
  const selectLink = useStore((s) => s.selectLink);
  const toast = useStore((s) => s.toast);
  const telemetry = useStore((s) => s.telemetry);
  const history = useStore((s) => s.history);
  const selectedUids = useStore((s) => s.selectedUids);
  const sheet = useSheetResize();
  const [name, setName] = useState("");
  const [customOpts, setCustomOpts] = useState<string | null>(null);
  const [imageName, setImageName] = useState<string | null>(null);
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [cpuDraft, setCpuDraft] = useState<number>(1);
  const [ramDraft, setRamDraft] = useState<number>(512);
  const [diskSize, setDiskSize] = useState("8");
  const BOOT_LABELS: Record<string, string> = { disk: "Hard disk", cd: "CD-ROM", network: "Network boot", menu: "Boot menu" };
  const [bootOrder, setBootOrder] = useState<string[]>(["disk", "cd", "network", "menu"]);
  const bootTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [ciOpen, setCiOpen] = useState(false);
  const [ciUser, setCiUser] = useState("");
  const [ciPass, setCiPass] = useState("");
  const [ciDnsInt, setCiDnsInt] = useState("");
  const [ciDnsSrv, setCiDnsSrv] = useState("");
  const [ciIps, setCiIps] = useState<Record<string, string>>({});
  const [ciModes, setCiModes] = useState<Record<string, string>>({});
  const [baseImages, setBaseImages] = useState<{ name: string; size: number }[]>([]);
  const [disks, setDisks] = useState<{ name: string; size: number; backing_file?: string; is_boot_disk?: boolean }[]>([]);
  useEffect(() => {
    const n = selectedUid ? ws?.nodes.find((x) => x.uid === selectedUid) : undefined;
    if (n) {
      setCpuDraft(n.cpu); setRamDraft(n.ram_mb);
      const first = n.boot_priority || "disk";
      setBootOrder([first, ...["disk", "cd", "network", "menu"].filter((x) => x !== first)]);
      setCiOpen(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedUid]);
  useEffect(() => {
    if (!selectedUid) return;
    api.baseImages().then((list: any) => { if (Array.isArray(list)) setBaseImages(list); }).catch(() => { /* keep */ });
    api.disks(selectedUid).then((list: any) => { if (Array.isArray(list)) setDisks(list); }).catch(() => setDisks([]));
  }, [selectedUid]);

  const link = selectedLinkId ? linkById(ws, selectedLinkId) : undefined;
  const node = selectedUid ? nodeByUid(ws, selectedUid) : undefined;
  const close = () => { selectNode(null); selectLink(null); selectShape(null); };
  const shape = selectedShapeId ? ws?.shapes.find((s) => s.id === selectedShapeId) : undefined;

  const isVM = !!node && node.type !== "passive" && !(node.type === "switch" && node.subtype === "unmanaged");
  const isSegment = !!node && (node.subtype === "cloud" || node.subtype === "expose" || node.subtype === "tailnet");
  const [tailnetStatus, setTailnetStatus] = useState<any>(null);
  useEffect(() => {
    if (node?.subtype === "tailnet") {
      api.tailnetStatus().then((s) => setTailnetStatus(s)).catch(() => setTailnetStatus(null));
    }
  }, [node?.uid, node?.subtype]);
  const on = !!node && (node.observed_state === "running" || (node.type === "passive" && node.power !== "off"));
  const deleteBlocked = on || (!!node && (node.observed_state === "paused" || node.observed_state === "starting"));
  const tel = node ? telemetry[node.uid] : undefined;
  const points = node ? (history[node.uid] ?? []) : [];
  // Charts turn gray whenever the machine is off (powered off from the
  // guest console, shut down from the UI, or never started yet).
  const chartOff = !node || (node.observed_state !== "running" && node.observed_state !== "paused");
  const last = points[points.length - 1];
  const linkedPort = (pid: string) =>
    node ? ws?.links.find((l) => (l.source.node_id === node.uid && l.source.port_id === pid) || (l.target.node_id === node.uid && l.target.port_id === pid)) : undefined;
  const peerOf = (pid: string) => {
    const l = linkedPort(pid);
    if (!l) return null;
    const other = node && l.source.node_id === node.uid ? l.target : l.source;
    const otherNode = ws?.nodes.find((n) => n.uid === other.node_id);
    return { link: l, node: otherNode, port: otherNode?.ports.find((p) => p.port_id === other.port_id) };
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


  const panelSheet = selectedUids.length > 1 ? (
    <SelectionPanel key="selection" uids={selectedUids} onChanged={onChanged} />
  ) : link && !node && open ? (
    <LinkInspector key="link" link={link} onClose={close} onChanged={onChanged} />
  ) : shape && open ? (
    <ShapeInspector key={`shape-${shape.id}-${shape.width ?? ""}x${shape.height ?? ""}`} shape={shape} onClose={close} onChanged={onChanged} />
  ) : node && open ? (
    <motion.aside
      key="node"
      initial={{ x: 440 }}
      animate={{ x: 0 }}
      exit={{ x: 440 }}
      transition={{ type: "spring", damping: 30, stiffness: 300 }}
      style={{ width: sheet.width }}
      className="fixed right-0 top-0 z-40 flex h-full max-w-[94vw] flex-col border-l border-neutral-200/70 bg-white shadow-2xl dark:border-neutral-800 dark:bg-neutral-900"
      aria-label={`Details for ${node.name}`}
    >
      <ResizeHandle onDown={sheet.startResize} />
      <div className="scroll-thin overflow-y-auto">
        <div className="px-4 pb-3 pt-4">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <input
                aria-label="Node name"
                className="w-full bg-transparent text-[16px] font-semibold tracking-tight outline-none"
                value={name || node.name}
                onChange={(e) => setName(e.target.value)}
                onBlur={() => {
                  if (name && name !== node.name) void act(() => api.patchNode(node.uid, { name }), "Name updated");
                  setName("");
                }}
              />
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-neutral-500">
                <span>{node.profile}</span>
                <span aria-hidden>·</span>
                <span className="mono">{node.uid.slice(0, 13)}…</span>
                <button type="button" aria-label="Copy UID" className="cursor-pointer rounded p-0.5 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  onClick={async () => { await navigator.clipboard.writeText(node.uid); toast("UID copied", "success"); }}>
                  <Copy className="size-3.5" />
                </button>
                {node.locked ? (
                  <span className="inline-flex items-center gap-1 text-neutral-400" title="Hardware locked" aria-label="Hardware locked">
                    <Lock className="size-3.5" aria-hidden />
                  </span>
                ) : null}
                {node.type === "custom" ? <Chip size="sm" variant="soft" color="warning">custom / non-hw</Chip> : null}
              </div>
            </div>
            <span className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium" style={{ color: stateColor(node.observed_state) }}>
              ● {node.observed_state}
            </span>
            <button type="button" aria-label="Close details" className="cursor-pointer rounded-md p-1 hover:bg-neutral-100 dark:hover:bg-neutral-800" onClick={close}>
              <Xmark className="size-4" />
            </button>
          </div>

          {isVM ? (
            <Button className="mt-3 w-full rounded-full bg-neutral-900 text-white dark:bg-white dark:text-neutral-900" onPress={() => setConsoleUid(node.uid)}>
              <TerminalIcon className="size-4" /> Open Console Machine
            </Button>
          ) : null}

          <div className="mt-2 flex gap-2">
            {node.type === "passive" ? (
              <Button size="sm" variant="secondary" className="flex-1 rounded-full" onPress={() => void act(() => api.patchNode(node.uid, { power: node.power === "off" ? "on" : "off" }))}>
                {node.power === "off" ? "Power on" : "Power off"}
              </Button>
            ) : (
              <>
                <Button size="sm" className="flex-1 rounded-full" isDisabled={on} onPress={() => void act(() => api.power(node.uid, "start"), `${node.name} started`)}>
                  <CirclePlay className="size-4" /> Start
                </Button>
                <Button size="sm" variant="secondary" className="flex-1 rounded-full" isDisabled={!on} onPress={() => void act(() => api.power(node.uid, "shutdown"), `${node.name} shut down`)}>
                  <CirclePause className="size-4" /> Shutdown
                </Button>
                <Button size="sm" variant="tertiary" className="rounded-full" isDisabled={!on} onPress={() => void act(() => api.power(node.uid, "force_off"), `${node.name} forced off`)}>Force off</Button>
              </>
            )}
          </div>

          {isVM ? (
            <>
              <SectionTitle>Metrics (last 5 minutes)</SectionTitle>
              <div className="space-y-2">
                <MetricChart title="CPU" unit="%" points={points} pick={(p) => p.cpu} color={chartOff ? "#9ca3af" : "#2563eb"} lastText={last ? last.cpu.toFixed(1) : "-"} />
                <MetricChart title="Memory" unit="MB" points={points} pick={(p) => p.ram} color={chartOff ? "#9ca3af" : "#7c3aed"} lastText={last ? String(Math.round(last.ram)) : "-"} />
                <MetricChart title="Network RX (all ports)" unit="/s" points={points} pick={(p) => p.rxRate} color={chartOff ? "#9ca3af" : "#1a7f37"} lastText={last ? fmtRate(last.rxRate) : "-"} />
                <MetricChart title="Network TX (all ports)" unit="/s" points={points} pick={(p) => p.txRate} color={chartOff ? "#9ca3af" : "#2563eb"} lastText={last ? fmtRate(last.txRate) : "-"} />
                {tel ? (
                  <p className="text-[11px] text-neutral-400">
                    RX total {fmtBytes(tel.rx_bytes)} · TX total {fmtBytes(tel.tx_bytes)} · guest agent {tel.guest_agent ? "detected" : "not available (host metrics)"}
                    {tel.uptime_sec ? ` · uptime ${tel.uptime_sec}s` : ""}
                  </p>
                ) : null}
              </div>
            </>
          ) : null}

          <SectionTitle>Hardware</SectionTitle>
          <div className="space-y-1 text-[13px]">
            <KV k="Type" v={`${node.type}${node.subtype ? " / " + node.subtype : ""}`} />
            <KV k="Profile" v={node.profile} />
            {(node.subtype === "cloud" || node.subtype === "expose" || node.subtype === "tailnet") ? (
              <div className="flex items-center justify-between gap-2 rounded-lg bg-neutral-50 px-3 py-1.5 dark:bg-neutral-800/60">
                <span className="text-neutral-500">Interface IP</span>
                <input
                  aria-label="Interface IP"
                  className="mono w-32 rounded-md border border-neutral-200 bg-white px-2 py-1 text-[12px] dark:border-neutral-700 dark:bg-neutral-900"
                  defaultValue={node.subnet || (node.subtype === "cloud" ? "10.0.0.1/22" : node.subtype === "expose" ? "10.0.6.1/24" : "10.0.7.1/24")}
                  key={node.uid + (node.subnet ?? "")}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    const cur = node.subnet || (node.subtype === "cloud" ? "10.0.0.1/22" : node.subtype === "expose" ? "10.0.6.1/24" : "10.0.7.1/24");
                    if (v && v !== cur) {
                      setConfirmReq({
                        title: "Change interface IP?",
                        message: `The ${node.subtype} segment gateway of ${node.name} changes to ${v}. Attached VMs must use an address in that prefix with this IP as gateway.`,
                        confirmLabel: "Change IP",
                        danger: false,
                        run: async () => { await act(() => api.patchNode(node.uid, { subnet: v }), "Interface IP updated"); },
                      });
                    }
                  }}
                />
              </div>
            ) : null}
            <KV k="Firmware / machine" v={`${node.firmware} · ${node.machine}`} />
            {isVM ? <KV k="CPU / RAM" v={`${node.cpu} vCPU · ${node.ram_mb} MB${node.locked ? " (from template)" : ""}`} /> : <KV k="Resources" v="Passive device, 0 MB RAM" />}
            {isSegment ? (
              <p className="text-[11px] leading-relaxed text-neutral-400">
                {node.subtype === "cloud"
                  ? "Starting a VM wired to this segment activates the NAT automatically (Start on this node works too). VMs here must use an IP in the same prefix as the interface IP and set their default gateway to that interface IP, otherwise they can reach the gateway but nothing beyond it. RouterOS: /ip route add gateway=<interface IP>. Alpine: ip route add default via <interface IP>."
                  : node.subtype === "expose"
                    ? "WireGuard clients reach this subnet only. VMs here should reply via the interface IP as their default gateway so return traffic finds the tunnel."
                    : "VMs here use the interface IP as their default gateway. The segment subnet is advertised to your tailnet; approve the route in the Tailscale admin console."}
              </p>
            ) : null}
            <KV k="Networking" v={ws?.host?.networking_mode === "socket" ? "socket/multicast (fallback, slower)" : "tap (native)"} />
            {node.subtype === "tailnet" ? (
              <>
                <KV k="Tailscale IP" v={tailnetStatus?.logged_in ? (tailnetStatus.ip ?? "-") : "not connected"} />
                <KV k="Tailnet host" v={tailnetStatus?.hostname ?? "-"} />
                <KV k="Account" v={tailnetStatus?.account ?? "-"} />
              </>
            ) : null}
            <KV k="Desired state" v={node.desired_power} />
            <KV k="Auto-restart attempts" v={String(node.restart_attempts)} />
            {node.pid ? <KV k="QEMU PID" v={String(node.pid)} /> : null}
          </div>

          {!isSegment ? (
            <>
          <SectionTitle>Base image</SectionTitle>
          <Select
            className="w-full"
            aria-label="Base image"
            value={node.image || "__none__"}
            onChange={(v) => {
              const name = String(v ?? "");
              const target = name === "__none__" ? "" : name;
              if (target === (node.image ?? "")) return;
              setConfirmReq({
                title: "Change base image?",
                message: `The base image of ${node.name} changes to "${target || "none"}". The existing disk overlay keeps its current backing until it is reset (Reset disk to base).`,
                confirmLabel: "Change image",
                danger: false,
                run: async () => { await act(() => api.patchNode(node.uid, { image: target }), "Base image updated"); },
              });
            }}
          >
            <Select.Trigger>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                <ListBox.Item id="__none__" textValue="No base image">
                  No base image
                  <ListBox.ItemIndicator />
                </ListBox.Item>
                {(node.image && !baseImages.some((b) => b.name === node.image)
                  ? [{ name: node.image, size: 0 }, ...baseImages]
                  : baseImages
                ).map((b) => (
                  <ListBox.Item key={b.name} id={b.name} textValue={b.name}>
                    <span className="mono">{b.name}</span>
                    {b.size ? <span className="text-neutral-400"> · {fmtBytes(b.size)}</span> : null}
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>
          <p className="mt-1 text-[11px] text-neutral-400">Images live on the host. Upload new ones in Config &gt; Base images.</p>

          <SectionTitle>Disks</SectionTitle>
          <div className="space-y-1.5">
            {disks.length === 0 ? (
              <p className="text-[12px] text-neutral-400">No disk created yet. The boot disk is created from the base image on first start.</p>
            ) : disks.map((d) => (
              <div key={d.name} className="rounded-lg bg-neutral-50 px-3 py-2 dark:bg-neutral-800/60">
                <div className="flex items-center justify-between gap-2">
                  <span className="mono truncate text-[12px] font-medium">{d.name}</span>
                  {d.is_boot_disk ? <Chip size="sm" variant="soft">boot</Chip> : null}
                </div>
                <p className="mt-0.5 truncate text-[11px] text-neutral-500">
                  {fmtBytes(d.size)}{d.backing_file ? ` · backing ${d.backing_file.split("/").pop()}` : ""} · {(d as any).mounted === false ? "unmounted" : "mounted"}
                </p>
                {!d.is_boot_disk ? (
                  <div className="mt-1.5 flex gap-1.5">
                    <Button size="sm" variant="secondary" className="rounded-full" isDisabled={on} onPress={async () => {
                      const list = (node.unmounted_disks ?? []).filter((x) => x !== d.name);
                      if ((d as any).mounted !== false) list.push(d.name);
                      try {
                        await api.patchNode(node.uid, { unmounted_disks: list });
                        toast((d as any).mounted === false ? "Disk mounted (applies at next start)" : "Disk unmounted", "success");
                        await onChanged();
                        setDisks(await api.disks(node.uid));
                      } catch (e: any) { toast(e.message, "error"); }
                    }}>
                      {(d as any).mounted === false ? "Mount" : "Unmount"}
                    </Button>
                    <Button size="sm" variant="tertiary" className="rounded-full text-red-600" isDisabled={on || (d as any).mounted !== false} onPress={() => setConfirmReq({
                      title: "Delete this disk?",
                      message: `The virtual disk ${d.name} of ${node.name} will be permanently deleted.`,
                      confirmLabel: "Delete disk",
                      run: async () => {
                        try {
                          await api.deleteDisk(node.uid, d.name);
                          toast("Disk deleted", "success");
                          await onChanged();
                          setDisks(await api.disks(node.uid));
                        } catch (e: any) { toast(e.message, "error"); }
                      },
                    })}>
                      Delete
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
            {disks.some((d) => d.name === "cloudinit.iso") ? (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Chip size="sm" variant="soft" color="success">cloud-init attached</Chip>
                <Button size="sm" variant="secondary" className="rounded-full" onPress={() => setCiOpen((v) => !v)}>Edit cloud-init</Button>
                <Button size="sm" variant="tertiary" className="rounded-full text-red-600" isDisabled={on} onPress={() => setConfirmReq({
                  title: "Remove cloud-init drive?",
                  message: `The cloud-init drive of ${node.name} will be detached and deleted.`,
                  confirmLabel: "Remove drive",
                  run: async () => {
                    try { await api.deleteCloudInit(node.uid); toast("Cloud-init drive removed", "success"); await onChanged(); setDisks(await api.disks(node.uid)); }
                    catch (e: any) { toast(e.message, "error"); }
                  },
                })}>Remove</Button>
              </div>
            ) : (
              <div className="pt-1">
                <Button size="sm" variant="secondary" className="rounded-full" onPress={() => setCiOpen((v) => !v)}>
                  {ciOpen ? "Close cloud-init options" : "Add cloud-init drive"}
                </Button>
              </div>
            )}
            {ciOpen ? (
              <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className="space-y-2 overflow-hidden rounded-xl bg-neutral-50 p-3 dark:bg-neutral-800/60">
                <p className="text-[12px] text-neutral-500">Attached as a config drive at next start. Interfaces below are informational; edit only their IP addressing.</p>
                <div className="grid grid-cols-2 gap-2">
                  <input className="w-full rounded-lg border border-neutral-200 px-2 py-1.5 text-[13px] dark:border-neutral-700 dark:bg-neutral-800" value={ciUser} onChange={(e) => setCiUser(e.target.value)} placeholder="Username" aria-label="Cloud-init username" />
                  <input className="w-full rounded-lg border border-neutral-200 px-2 py-1.5 text-[13px] dark:border-neutral-700 dark:bg-neutral-800" type="password" value={ciPass} onChange={(e) => setCiPass(e.target.value)} placeholder="Password" aria-label="Cloud-init password" />
                  <input className="w-full rounded-lg border border-neutral-200 px-2 py-1.5 text-[13px] dark:border-neutral-700 dark:bg-neutral-800" value={ciDnsInt} onChange={(e) => setCiDnsInt(e.target.value)} placeholder="Internal DNS (lab.local)" aria-label="Cloud-init internal DNS" />
                  <input className="w-full rounded-lg border border-neutral-200 px-2 py-1.5 text-[13px] dark:border-neutral-700 dark:bg-neutral-800" value={ciDnsSrv} onChange={(e) => setCiDnsSrv(e.target.value)} placeholder="DNS server (1.1.1.1)" aria-label="Cloud-init DNS server" />
                </div>
                {node.ports.map((p) => (
                  <div key={p.port_id} className="rounded-lg bg-white/70 px-3 py-2 dark:bg-neutral-900/50">
                    <p className="text-[11px] text-neutral-500">
                      <span className="font-semibold text-neutral-700 dark:text-neutral-200">{p.ui_label}</span>{" "}
                      <span className="mono">{p.guest_iface}</span> · <span className="mono">{p.mac || "-"}</span> · {p.kind}
                    </p>
                    <div className="mt-1.5 flex gap-2">
                      <input className="min-w-0 flex-1 rounded-lg border border-neutral-200 px-2 py-1.5 text-[12px] dark:border-neutral-700 dark:bg-neutral-800" value={ciIps[p.port_id] ?? ""} onChange={(e) => setCiIps((m) => ({ ...m, [p.port_id]: e.target.value }))} placeholder="192.168.1.1/24" aria-label={`IP address for ${p.ui_label}`} />
                      <Select className="w-[110px] shrink-0" aria-label={`Address mode for ${p.ui_label}`} value={ciModes[p.port_id] || "dhcp"} onChange={(v) => setCiModes((m) => ({ ...m, [p.port_id]: String(v ?? "dhcp") }))}>
                        <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
                        <Select.Popover><ListBox>
                          <ListBox.Item id="dhcp" textValue="DHCP">DHCP<ListBox.ItemIndicator /></ListBox.Item>
                          <ListBox.Item id="static" textValue="Static">Static<ListBox.ItemIndicator /></ListBox.Item>
                        </ListBox></Select.Popover>
                      </Select>
                    </div>
                  </div>
                ))}
                <Button size="sm" className="rounded-full" isDisabled={on} onPress={async () => {
                  try {
                    await api.saveCloudInit(node.uid, {
                      username: ciUser, password: ciPass, dns_internal: ciDnsInt, dns_server: ciDnsSrv,
                      ports: node.ports.map((p) => ({ port_id: p.port_id, address: ciIps[p.port_id] ?? "", mode: ciModes[p.port_id] || "dhcp" })),
                    });
                    toast("Cloud-init drive saved (applies at next start)", "success");
                    setCiOpen(false);
                    await onChanged();
                    setDisks(await api.disks(node.uid));
                  } catch (e: any) { toast(e.message, "error"); }
                }}>
                  Save &amp; attach cloud-init
                </Button>
              </motion.div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <Select className="w-[110px]" aria-label="New disk size" value={diskSize} onChange={(v) => setDiskSize(String(v ?? "8"))}>
                <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
                <Select.Popover><ListBox>
                  {["4", "8", "20", "50", "100"].map((s) => (
                    <ListBox.Item key={s} id={s} textValue={`${s} GB`}>{s} GB<ListBox.ItemIndicator /></ListBox.Item>
                  ))}
                </ListBox></Select.Popover>
              </Select>
              <Button size="sm" variant="secondary" className="rounded-full" isDisabled={on} onPress={async () => {
                try {
                  await api.addDisk(node.uid, parseInt(diskSize, 10) || 8);
                  toast(`Disk created (${diskSize} GB, unmounted)`, "success");
                  await onChanged();
                  setDisks(await api.disks(node.uid));
                } catch (e: any) { toast(e.message, "error"); }
              }}>
                Add new disk
              </Button>
            </div>
            <p className="text-[11px] leading-relaxed text-neutral-400">New disks start unmounted. Mount one to attach it at the next start; unmounted disks do not consume a drive slot and can be deleted. Node disks are removed together with the node.</p>
          </div>

          <SectionTitle>Boot priority</SectionTitle>
          <Reorder.Group
            axis="y"
            values={bootOrder}
            onReorder={(v) => {
              setBootOrder(v);
              if (bootTimer.current) clearTimeout(bootTimer.current);
              bootTimer.current = setTimeout(() => {
                if (v[0] && v[0] !== node.boot_priority) {
                  void act(() => api.patchNode(node.uid, { boot_priority: v[0] }), "Boot priority saved");
                }
              }, 600);
            }}
            className="space-y-1.5"
          >
            {bootOrder.map((id) => (
              <Reorder.Item
                key={id}
                value={id}
                whileDrag={{ scale: 1.02 }}
                className="flex cursor-grab items-center gap-2 rounded-lg bg-neutral-50 px-3 py-2 text-[13px] active:cursor-grabbing dark:bg-neutral-800/60"
              >
                <span aria-hidden className="text-neutral-400 select-none">&#8942;&#8942;</span>
                <span className="flex-1">{BOOT_LABELS[id] ?? id}</span>
                {id === bootOrder[0] ? <Chip size="sm" variant="soft">boots first</Chip> : null}
              </Reorder.Item>
            ))}
          </Reorder.Group>
          <p className="mt-1 text-[11px] text-neutral-400">Drag to reorder. The first item boots first and is saved automatically.</p>

          {node.type === "passive" ? (
            <>
              <SectionTitle>Media</SectionTitle>
              <Select
                className="w-full"
                aria-label="Media profile"
                value={node.media_profile ?? "cat6-1g"}
                onChange={(v) => void act(() => api.patchNode(node.uid, { media_profile: String(v ?? "cat6-1g") }), "Media updated")}
              >
                <Select.Trigger>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    {MEDIA_OPTIONS.map(([id, label]) => (
                      <ListBox.Item key={id} id={id} textValue={label}>
                        {label}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
            </>
          ) : null}

            </>
          ) : (
            <p className="mt-2 text-[12px] leading-relaxed text-neutral-400">Segment node: no base image or disks. Configure its interface IP above and cable VMs into its ports.</p>
          )}

          <SectionTitle>Ports &amp; cabling</SectionTitle>
          {pending && pending.fromUid !== node.uid ? (
            <p className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-[12px] text-amber-800 dark:bg-amber-950 dark:text-amber-200">
              Drag a cable from the source node's port handle to this node to connect it.
            </p>
          ) : null}
          <div className="space-y-2">
            {node.ports.length === 0 ? (
              <p className="text-[13px] text-neutral-500">This node has no ports yet. For custom nodes, define ethernet in the custom QEMU options below or add a port.</p>
            ) : null}
            {node.ports.map((p) => {
              const peer = peerOf(p.port_id);
              return (
                <div key={p.port_id} className="rounded-xl bg-neutral-50 p-3 dark:bg-neutral-800/60">
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-semibold">{p.ui_label}</span>
                    <Chip size="sm" variant="soft">{p.kind}</Chip>
                  </div>
                  <dl className="mt-1.5 space-y-0.5 text-[12px] text-neutral-600 dark:text-neutral-300">
                    <div className="flex justify-between"><dt>Guest interface</dt><dd className="mono">{p.guest_iface} (as virtual)</dd></div>
                    {p.mac ? <div className="flex justify-between"><dt>MAC</dt><dd className="mono">{p.mac}</dd></div> : null}
                    <div className="flex justify-between"><dt>IP</dt><dd className="text-neutral-400">guest-managed</dd></div>
                    <div className="flex justify-between"><dt>Speed</dt><dd>{portSpeed(p) ? `${portSpeed(p)} Mbps` : "-"}</dd></div>
                    <div className="flex justify-between"><dt>PCI</dt><dd className="mono">{p.pci_addr}</dd></div>
                    {p.host_if ? <div className="flex justify-between"><dt>host_if</dt><dd className="mono">{p.host_if}</dd></div> : null}
                    {p.kind === "combo" ? <div className="flex justify-between"><dt>Active side</dt><dd>{p.active_socket ?? "not selected"}</dd></div> : null}
                  </dl>
                  <div className="mt-2">
                    {peer ? (
                      <span className="text-[12px] text-neutral-600 dark:text-neutral-300">
                        Connected to <b>{peer.node?.name}</b> ({peer.port?.ui_label}) · {peer.link.state}
                      </span>
                    ) : (
                      <span className="text-[12px] text-neutral-400">Not connected. Drag a cable from this port's handle to another node.</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {isVM ? (
            <>
              <SectionTitle>Settings</SectionTitle>
              <label className="mb-1 block text-[12px] text-neutral-500" htmlFor="qemu-opts">
                Custom QEMU options {node.type === "custom" ? "(free, including manual ethernet)" : "(ethernet area is managed by Caelia)"}
              </label>
              <textarea
                id="qemu-opts"
                className="mono w-full rounded-lg border border-neutral-200 px-2 py-1.5 text-[12px] dark:border-neutral-700 dark:bg-neutral-800"
                rows={3}
                placeholder={node.type === "custom" ? "-netdev user,id=n0 -device virtio-net-pci,netdev=n0" : "-cpu host"}
                value={customOpts ?? node.custom_qemu_opts ?? ""}
                onChange={(e) => setCustomOpts(e.target.value)}
              />
              <Button size="sm" variant="secondary" className="mt-1.5 rounded-full" onPress={() => setConfirmReq({
                  title: "Save QEMU options?",
                  message: `Custom QEMU options modify the hardware definition of ${node.name} and apply on the next start.`,
                  confirmLabel: "Save options",
                  danger: false,
                  run: async () => { await act(() => api.patchNode(node.uid, { custom_qemu_opts: customOpts ?? "" }), "QEMU options saved"); },
                })}>
                Save options
              </Button>
            </>
          ) : null}

          {node.type === "compute" ? (
            <>
              <SectionTitle>Resources</SectionTitle>
              <div className="flex flex-wrap items-end gap-2">
                <label className="block">
                  <span className="mb-1 block text-[12px] text-neutral-500">vCPU</span>
                  <input type="number" min={1} className="w-20 rounded-lg border border-neutral-200 px-2 py-1.5 text-[13px] dark:border-neutral-700 dark:bg-neutral-800" value={cpuDraft} onChange={(e) => setCpuDraft(parseInt(e.target.value, 10) || 1)} aria-label="vCPU count" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12px] text-neutral-500">RAM (MB)</span>
                  <input type="number" min={128} step={128} className="w-24 rounded-lg border border-neutral-200 px-2 py-1.5 text-[13px] dark:border-neutral-700 dark:bg-neutral-800" value={ramDraft} onChange={(e) => setRamDraft(parseInt(e.target.value, 10) || 128)} aria-label="RAM in MB" />
                </label>
                <Button size="sm" variant="secondary" className="rounded-full" isDisabled={on || (cpuDraft === node.cpu && ramDraft === node.ram_mb)} onPress={() => setConfirmReq({
                  title: "Upgrade hardware resources?",
                  message: `${node.name} will change to ${cpuDraft} vCPU and ${ramDraft} MB RAM at the next start. Host capacity is ${ws?.host?.cpu_count ?? "?"} vCPU / ${ws?.host?.ram_mb ? Math.round(ws.host.ram_mb) : "?"} MB.`,
                  confirmLabel: "Apply resources",
                  danger: false,
                  run: async () => { await act(() => api.patchNode(node.uid, { cpu: cpuDraft, ram_mb: ramDraft }), "CPU/RAM updated"); },
                })}>
                  Apply
                </Button>
              </div>
              <p className="mt-1 text-[11px] text-neutral-400">Compute nodes may upgrade CPU/RAM within host capacity. Ports stay locked to the profile.</p>
            </>
          ) : null}

          <SectionTitle>Actions</SectionTitle>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" className="rounded-full" onPress={() => void act(async () => { await api.duplicateNode(node.uid); }, "Node duplicated")}>Duplicate</Button>
            {isVM ? <Button size="sm" variant="secondary" className="rounded-full" isDisabled={on} onPress={() => void act(() => api.resetDisk(node.uid), "Disk reset to base image")}>Reset disk to base</Button> : null}
            {node.type === "compute" && (node.subtype === "pc" || node.subtype === "server") ? (
              <Button size="sm" variant="secondary" className="rounded-full" isDisabled={on} onPress={() => void act(() => api.addPort(node.uid, "pcie_nic"), "PCIe NIC added")}>Add PCIe NIC</Button>
            ) : null}
            {node.type === "custom" ? (
              <Button size="sm" variant="secondary" className="rounded-full" isDisabled={on} onPress={() => void act(() => api.addPort(node.uid, "custom"), "Port added")}>Add port</Button>
            ) : null}
          </div>

          <div className="mb-4 mt-5 border-t border-neutral-100 pt-3 dark:border-neutral-800">
            
              <Button size="sm" variant="tertiary" className="rounded-full text-red-600" isDisabled={deleteBlocked} onPress={() => setConfirmReq({
                  title: "Delete this node?",
                  message: `Only ${node.name} will be deleted, including its disk overlay. Twin nodes with the same name are not affected.`,
                  confirmLabel: "Delete node",
                  run: async () => { await act(async () => { await api.deleteNode(node.uid); close(); }, "Node deleted"); },
                })}>
                <TrashBin className="size-4" /> Delete node
              </Button>
            {deleteBlocked ? <p className="mt-1 text-[12px] text-neutral-400">Shut the node down first to delete it.</p> : null}
          </div>
        </div>
      </div>
      <ConfirmModal request={confirmReq} onClose={() => setConfirmReq(null)} />
    </motion.aside>
  ) : null;
  return <AnimatePresence initial={false}>{panelSheet}</AnimatePresence>;
}

function KV({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between rounded-lg bg-neutral-50 px-3 py-1.5 dark:bg-neutral-800/60">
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
  const [linkName, setLinkName] = useState(link.name ?? "");
  const sheet = useSheetResize();
  const allowed = src && dst && srcPort && dstPort ? allowedMedia(src, srcPort, dst, dstPort) : [];
  const mediaKind = mediaInfo(media.profile)?.kind;
  const showDbm = mediaKind === "fiber" || src?.type === "passive" || dst?.type === "passive";
  const colorOptions = ["", "#111827", "#2563eb", "#1a7f37", "#d97706", "#c0392b", "#7c3aed"];
  const rx = media.rx_dbm || (media.tx_dbm ? media.tx_dbm - media.loss_db : 0);
  const margin = rx - (media.rx_sensitivity_dbm || -24);

  const save = async () => {
    try {
      await api.patchLink(link.id, { media });
      toast("Link media updated", "success");
      await onChanged();
    } catch (e: any) { toast(e.message, "error"); }
  };

  return (
    <motion.aside
      initial={{ x: 440 }}
      animate={{ x: 0 }}
      exit={{ x: 440 }}
      transition={{ type: "spring", damping: 30, stiffness: 300 }}
      style={{ width: sheet.width }}
      className="fixed right-0 top-0 z-40 flex h-full max-w-[94vw] flex-col border-l border-neutral-200/70 bg-white shadow-2xl dark:border-neutral-800 dark:bg-neutral-900"
      aria-label="Cable details"
    >
      <ResizeHandle onDown={sheet.startResize} />
      <div className="scroll-thin overflow-y-auto px-4 py-4 text-[13px]">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-semibold tracking-tight">
              {src?.name} <span className="font-normal text-neutral-400">({srcPort?.ui_label})</span> ↔ {dst?.name} <span className="font-normal text-neutral-400">({dstPort?.ui_label})</span>
            </p>
            <p className="mt-0.5 text-[11px]" style={{ color: stateColor(link.state) }}>● {link.state}</p>
          </div>
          <button type="button" aria-label="Close cable details" className="cursor-pointer rounded-md p-1 hover:bg-neutral-100 dark:hover:bg-neutral-800" onClick={onClose}>
            <Xmark className="size-4" />
          </button>
        </div>

        <div className="mt-3">
          <label className="block">
            <span className="mb-1 block text-[12px] text-neutral-500">Cable name</span>
            <input
              className="w-full rounded-lg border border-neutral-200 px-2 py-1.5 text-[13px] dark:border-neutral-700 dark:bg-neutral-800"
              value={linkName}
              placeholder="e.g. ISP uplink to core"
              aria-label="Cable name"
              onChange={(e) => setLinkName(e.target.value)}
              onBlur={async () => {
                if (linkName !== (link.name ?? "")) {
                  try { await api.patchLink(link.id, { name: linkName }); await onChanged(); }
                  catch (e: any) { toast(e.message, "error"); }
                }
              }}
            />
          </label>
        </div>
        <div className="mt-4 space-y-3">
          <label className="block">
            <span className="mb-1 block text-[12px] text-neutral-500">Media / cable profile</span>
<Select
              className="w-full"
              aria-label="Media or cable profile"
              value={media.profile}
              onChange={(v) => setMedia({ ...media, profile: String(v ?? "cat6-1g") })}
            >
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  {(allowed.length ? allowed.map((m) => [m.id, m.label] as [string, string]) : MEDIA_OPTIONS).map(([id, label]) => (
                    <ListBox.Item key={id} id={id} textValue={label}>
                      {label}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
          </label>
          <div className="flex items-center justify-between rounded-lg bg-neutral-50 px-3 py-2 dark:bg-neutral-800/60">
            <span className="text-neutral-500">Speed</span>
            <span className="font-medium">{media.rate_mbps} Mbps <span className="font-normal text-neutral-400">(from cable type)</span></span>
          </div>
          {srcPort && dstPort ? (
            <p className="text-[11px] text-neutral-400">
              Slowest port on this cable: {Math.min(portSpeed(srcPort) || Infinity, portSpeed(dstPort) || Infinity) === Infinity ? "unlimited" : `${Math.min(portSpeed(srcPort) || Infinity, portSpeed(dstPort) || Infinity)} Mbps`} ({srcPort.kind} &lt;-&gt; {dstPort.kind})
            </p>
          ) : null}
          <div>
            <span className="mb-1 block text-[12px] text-neutral-500">Cable color</span>
            <div className="flex flex-wrap gap-1.5">
              {colorOptions.map((c) => (
                <button
                  key={c || "auto"}
                  type="button"
                  aria-label={c ? `Color ${c}` : "Color by status"}
                  title={c || "By status"}
                  className={`size-6 cursor-pointer rounded-full border ${link.color === c ? "ring-2 ring-neutral-900 ring-offset-1 dark:ring-neutral-100" : "border-neutral-300 dark:border-neutral-600"}`}
                  style={{ background: c || "linear-gradient(90deg,#111827 50%,#9ca3af 50%)" }}
                  onClick={async () => {
                    try { await api.patchLink(link.id, { color: c }); await onChanged(); }
                    catch (e: any) { toast(e.message, "error"); }
                  }}
                />
              ))}
            </div>
          </div>
          {showDbm ? (
            <>
          <NumField label="Tx (dBm)" step="0.1" value={media.tx_dbm} onChange={(v) => setMedia({ ...media, tx_dbm: v })} />
          <NumField label="Rx (dBm)" step="0.1" value={media.rx_dbm} onChange={(v) => setMedia({ ...media, rx_dbm: v })} />
          <NumField label="Loss (dB)" step="0.1" value={media.loss_db} onChange={(v) => setMedia({ ...media, loss_db: v })} />
          <NumField label="Receiver sensitivity (dBm)" step="0.1" value={media.rx_sensitivity_dbm} onChange={(v) => setMedia({ ...media, rx_sensitivity_dbm: v })} />
          <NumField label="Delay (ms, netem)" value={media.delay_ms ?? 0} onChange={(v) => setMedia({ ...media, delay_ms: v })} />
          <NumField label="Forced loss (%)" step="0.1" value={media.loss_pct ?? 0} onChange={(v) => setMedia({ ...media, loss_pct: v })} />
          <label className="block">
            <span className="mb-1 block text-[12px] text-neutral-500">SFP vendor</span>
            <input className="w-full rounded-lg border border-neutral-200 px-2 py-1.5 dark:border-neutral-700 dark:bg-neutral-800" value={media.vendor ?? ""} onChange={(e) => setMedia({ ...media, vendor: e.target.value })} placeholder="Optional" />
          </label>
          <p className="rounded-lg bg-neutral-50 px-3 py-2 text-[12px] text-neutral-600 dark:bg-neutral-800/60 dark:text-neutral-300">
            Optical margin: <b style={{ color: margin < 0 ? "#c0392b" : margin < 3 ? "#d97706" : "#1a7f37" }}>{margin.toFixed(1)} dB</b>.
            {" "}Below 0 dB the link goes LOS/flapping. Below 3 dB, packet loss grows gradually on this media segment.
          </p>
            </>
          ) : null}

          <div className="rounded-lg bg-neutral-50 px-3 py-2 dark:bg-neutral-800/60">
            <Checkbox isSelected={media.flapping} onChange={(v) => setMedia({ ...media, flapping: v })}>
              <Checkbox.Content>
                <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
                Flapping
              </Checkbox.Content>
            </Checkbox>
          </div>
          <div className="flex gap-2 pb-2">
            <Button size="sm" className="flex-1 rounded-full" onPress={() => void save()}>Save media</Button>
            <Button size="sm" variant="tertiary" className="rounded-full text-red-600" onPress={async () => {
              try {
                await api.deleteLink(link.id);
                toast("Cable disconnected", "success");
                onClose();
                await onChanged();
              } catch (e: any) { toast(e.message, "error"); }
            }}>
              <TrashBin className="size-4" /> Disconnect cable
            </Button>
          </div>
        </div>
      </div>
    </motion.aside>
  );
}

function NumField({ label, value, onChange, step }: { label: string; value: number; onChange: (v: number) => void; step?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] text-neutral-500">{label}</span>
      <input
        type="number"
        step={step ?? "1"}
        className="w-full rounded-lg border border-neutral-200 px-2 py-1.5 dark:border-neutral-700 dark:bg-neutral-800"
        value={Number.isFinite(value) ? value : 0}
        onChange={(e) => onChange(parseFloat(e.target.value) || 0)}
      />
    </label>
  );
}



function ShapeInspector({ shape, onClose, onChanged }: { shape: { id: string; kind: string; x: number; y: number; width?: number; height?: number; text?: string; color?: string; bg_color?: string; border_style?: string }; onClose: () => void; onChanged: () => Promise<void> }) {
  const toast = useStore((s) => s.toast);
  const sheet = useSheetResize();
  const [text, setText] = useState(shape.text ?? "");
  const [w, setW] = useState(shape.width ?? 180);
  const [h, setH] = useState(shape.height ?? 110);
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [customColor, setCustomColor] = useState(/^#[0-9a-f]{6}$/i.test(shape.color ?? "") ? (shape.color as string) : "#888888");
  const [customBgColor, setCustomBgColor] = useState(/^#[0-9a-f]{6}$/i.test(shape.bg_color ?? "") ? (shape.bg_color as string) : "#dbeafe");
  const bgColors = ["#ffffff", "#fef3c7", "#dbeafe", "#dcfce7", "#fecdd3", "#f3e8ff"];
  const borderStyles = ["solid", "dashed", "dotted"] as const;
  const borderColors = ["#111827", "#2563eb", "#1a7f37", "#d97706", "#c0392b", "#7c3aed"];
  const noteColors = ["#fef3c7", "#fecdd3", "#dbeafe", "#dcfce7", "#f3e8ff"];
  const colors = shape.kind === "note" ? noteColors : borderColors;
  const title = shape.kind === "note" ? "Sticky note" : shape.kind === "text" ? "Text label" : "Shape";

  const save = async (patch: Record<string, unknown>, okMsg?: string) => {
    try {
      await api.upsertShape({ ...shape, ...patch });
      if (okMsg) toast(okMsg, "success");
      await onChanged();
    } catch (e: any) { toast(e.message, "error"); }
  };

  return (
    <motion.aside
      initial={{ x: 440 }} animate={{ x: 0 }} exit={{ x: 440 }}
      transition={{ type: "spring", damping: 30, stiffness: 300 }}
      style={{ width: sheet.width }}
      className="fixed right-0 top-0 z-40 flex h-full max-w-[94vw] flex-col border-l border-neutral-200/70 bg-white shadow-2xl dark:border-neutral-800 dark:bg-neutral-900"
      aria-label={title}
    >
      <ResizeHandle onDown={sheet.startResize} />
      <div className="scroll-thin overflow-y-auto px-4 py-4">
        <div className="flex items-start justify-between gap-2">
          <h2 className="text-[16px] font-semibold tracking-tight">{title}</h2>
          <button type="button" aria-label="Close details" className="cursor-pointer rounded-md p-1 hover:bg-neutral-100 dark:hover:bg-neutral-800" onClick={onClose}>
            <Xmark className="size-4" />
          </button>
        </div>

        <SectionTitle>Text</SectionTitle>
        <textarea
          aria-label={`${title} text`}
          className="w-full rounded-lg border border-neutral-200 px-2.5 py-2 text-[13px] dark:border-neutral-700 dark:bg-neutral-800"
          rows={shape.kind === "text" ? 2 : 4}
          value={text}
          placeholder={shape.kind === "note" ? "Write a note..." : shape.kind === "text" ? "Label text" : "Optional caption"}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => { if (text !== (shape.text ?? "")) void save({ text }, "Text saved"); }}
        />

        {shape.kind !== "text" ? (
          <>
            <SectionTitle>{shape.kind === "note" ? "Color" : "Border color"}</SectionTitle>
            <div className="flex flex-wrap gap-1.5">
              {colors.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Color ${c}`}
                  title={c}
                  className={`size-7 cursor-pointer rounded-full border ${(shape.color || colors[0]) === c ? "ring-2 ring-neutral-900 ring-offset-1 dark:ring-neutral-100" : "border-neutral-300 dark:border-neutral-600"}`}
                  style={{ background: c }}
                  onClick={() => void save({ color: c }, "Color updated")}
                />
              ))}
              <label
                className="relative size-7 cursor-pointer overflow-hidden rounded-full border border-neutral-300 dark:border-neutral-600"
                title="Custom color"
                style={{ background: "conic-gradient(#ef4444, #f59e0b, #84cc16, #06b6d4, #6366f1, #d946ef, #ef4444)" }}
              >
                <input
                  type="color"
                  aria-label="Custom color"
                  className="absolute inset-0 size-full cursor-pointer opacity-0"
                  value={/^#[0-9a-f]{6}$/i.test(shape.color ?? "") ? (shape.color as string) : customColor}
                  onChange={(e) => setCustomColor(e.target.value)}
                  onBlur={(e) => { if (e.target.value !== (shape.color ?? "")) void save({ color: e.target.value }, "Color updated"); }}
                />
              </label>
            </div>
            {shape.kind === "rect" ? (
              <>
                <SectionTitle>Background</SectionTitle>
                <div className="flex flex-wrap items-center gap-1.5">
                  {bgColors.map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-label={`Background ${c}`}
                      title={c}
                      className={`size-7 cursor-pointer rounded-full border ${(shape.bg_color || "") === c ? "ring-2 ring-neutral-900 ring-offset-1 dark:ring-neutral-100" : "border-neutral-300 dark:border-neutral-600"}`}
                      style={{ background: c }}
                      onClick={() => void save({ bg_color: c }, "Background updated")}
                    />
                  ))}
                  <label
                    className="relative size-7 cursor-pointer overflow-hidden rounded-full border border-neutral-300 dark:border-neutral-600"
                    title="Custom background color"
                    style={{ background: "conic-gradient(#ef4444, #f59e0b, #84cc16, #06b6d4, #6366f1, #d946ef, #ef4444)" }}
                  >
                    <input
                      type="color"
                      aria-label="Custom background color"
                      className="absolute inset-0 size-full cursor-pointer opacity-0"
                      value={/^#[0-9a-f]{6}$/i.test(shape.bg_color ?? "") ? (shape.bg_color as string) : customBgColor}
                      onChange={(e) => setCustomBgColor(e.target.value)}
                      onBlur={(e) => { if (e.target.value !== (shape.bg_color ?? "")) void save({ bg_color: e.target.value }, "Background updated"); }}
                    />
                  </label>
                  {shape.bg_color ? (
                    <button type="button" className="cursor-pointer rounded-md px-2 py-1 text-[12px] text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800" onClick={() => void save({ bg_color: "" }, "Background reset to theme default")}>
                      Default
                    </button>
                  ) : null}
                </div>
                <SectionTitle>Border style</SectionTitle>
                <div className="flex gap-1.5">
                  {borderStyles.map((bs) => (
                    <button
                      key={bs}
                      type="button"
                      aria-label={`Border style ${bs}`}
                      aria-pressed={(shape.border_style ?? "solid") === bs}
                      className={`flex flex-1 cursor-pointer flex-col items-center gap-1.5 rounded-lg border px-2 py-2 text-[12px] capitalize ${(shape.border_style ?? "solid") === bs ? "border-neutral-900 ring-1 ring-neutral-900 dark:border-neutral-100 dark:ring-neutral-100" : "border-neutral-200 dark:border-neutral-700"}`}
                      onClick={() => void save({ border_style: bs }, "Border style updated")}
                    >
                      <span className="block w-full max-w-10 border-t-[3px]" style={{ borderTopStyle: bs, borderTopColor: "currentColor" }} />
                      {bs}
                    </button>
                  ))}
                </div>
              </>
            ) : null}
            <SectionTitle>Size</SectionTitle>
            <div className="flex items-end gap-2">
              <label className="block">
                <span className="mb-1 block text-[12px] text-neutral-500">Width</span>
                <input type="number" min={60} className="w-24 rounded-lg border border-neutral-200 px-2 py-1.5 text-[13px] dark:border-neutral-700 dark:bg-neutral-800" value={w} onChange={(e) => setW(parseInt(e.target.value, 10) || 60)} onBlur={() => { if (w !== (shape.width ?? 180)) void save({ width: w }, "Size updated"); }} aria-label="Shape width" />
              </label>
              <label className="block">
                <span className="mb-1 block text-[12px] text-neutral-500">Height</span>
                <input type="number" min={40} className="w-24 rounded-lg border border-neutral-200 px-2 py-1.5 text-[13px] dark:border-neutral-700 dark:bg-neutral-800" value={h} onChange={(e) => setH(parseInt(e.target.value, 10) || 40)} onBlur={() => { if (h !== (shape.height ?? 110)) void save({ height: h }, "Size updated"); }} aria-label="Shape height" />
              </label>
            </div>
          </>
        ) : null}

        <div className="mt-6 border-t border-neutral-100 pt-3 dark:border-neutral-800">
          <Button size="sm" variant="tertiary" className="rounded-full text-red-600" onPress={() => setConfirmReq({
            title: `Delete this ${shape.kind}?`,
            message: "The annotation will be permanently removed from the canvas.",
            confirmLabel: "Delete",
            run: async () => {
              try {
                await api.deleteShape(shape.id);
                toast("Shape deleted", "success");
                onClose();
                await onChanged();
              } catch (e: any) { toast(e.message, "error"); }
            },
          })}>
            <TrashBin className="size-4" /> Delete
          </Button>
        </div>
      </div>
      <ConfirmModal request={confirmReq} onClose={() => setConfirmReq(null)} />
    </motion.aside>
  );
}

function SelectionPanel({ uids, onChanged }: { uids: string[]; onChanged: () => Promise<void> }) {
  const ws = useStore((s) => s.workspace);
  const toast = useStore((s) => s.toast);
  const setSelectedUids = useStore((s) => s.setSelectedUids);
  const selectNode = useStore((s) => s.selectNode);
  const sheet = useSheetResize();
  const [rackName, setRackName] = useState("");
  const nodeUids = uids.filter((id) => ws?.nodes.some((n) => n.uid === id));
  const rackId = ws?.nodes.find((n) => nodeUids.includes(n.uid) && n.rack_id)?.rack_id;
  const rack = ws?.racks.find((r) => r.id === rackId);

  const batch = async (action: string) => {
    try {
      const res: any = await api.batchPower(nodeUids, action);
      const failed = (res?.results ?? []).filter((r: any) => !r.ok);
      if (failed.length) toast(`${failed.length} of ${nodeUids.length} nodes failed (${action})`, "error");
      else toast(`Batch ${action} applied to ${nodeUids.length} nodes`, "success");
      await onChanged();
    } catch (e: any) { toast(e.message, "error"); }
  };

  const close = () => { setSelectedUids([]); selectNode(null); };

  return (
    <motion.aside
      initial={{ x: 440 }} animate={{ x: 0 }} exit={{ x: 440 }}
      transition={{ type: "spring", damping: 30, stiffness: 300 }}
      style={{ width: sheet.width }}
      className="fixed right-0 top-0 z-40 flex h-full max-w-[94vw] flex-col border-l border-neutral-200/70 bg-white shadow-2xl dark:border-neutral-800 dark:bg-neutral-900"
      aria-label="Selection actions"
    >
      <ResizeHandle onDown={sheet.startResize} />
      <div className="scroll-thin overflow-y-auto px-4 py-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-[16px] font-semibold tracking-tight">As selection ({nodeUids.length})</h2>
            <p className="mt-0.5 text-[12px] text-neutral-400">
              {nodeUids.map((id) => ws?.nodes.find((n) => n.uid === id)?.name).filter(Boolean).join(", ")}
            </p>
          </div>
          <button type="button" aria-label="Clear selection" className="cursor-pointer rounded-md p-1 hover:bg-neutral-100 dark:hover:bg-neutral-800" onClick={close}>
            <Xmark className="size-4" />
          </button>
        </div>

        <SectionTitle>Power</SectionTitle>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className="rounded-full" onPress={() => void batch("start")}>Turn on all</Button>
          <Button size="sm" variant="secondary" className="rounded-full" onPress={() => void batch("shutdown")}>Shutdown all</Button>
          <Button size="sm" variant="tertiary" className="rounded-full text-red-600" onPress={() => void batch("force_off")}>Turn off all (force)</Button>
        </div>

        <SectionTitle>Grouping</SectionTitle>
        <div className="space-y-2">
          <input
            aria-label="Rack name"
            className="w-full rounded-lg border border-neutral-200 px-2.5 py-2 text-[13px] dark:border-neutral-700 dark:bg-neutral-800"
            placeholder="Rack name"
            value={rackName}
            onChange={(e) => setRackName(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" className="rounded-full" onPress={async () => {
              try {
                await api.groupRack({ name: rackName || "Rack", node_uids: nodeUids });
                toast("Rack created. It follows its member nodes when they move.", "success");
                await onChanged();
              } catch (e: any) { toast(e.message, "error"); }
            }}>Group to rack</Button>
            {rackId ? (
              <Button size="sm" variant="secondary" className="rounded-full" onPress={async () => { await api.ungroupRack(rackId); toast("Rack released", "success"); await onChanged(); }}>
                Ungroup from {rack?.name ?? "rack"}
              </Button>
            ) : null}
          </div>
          <p className="text-[11px] leading-relaxed text-neutral-400">Rack bounds follow member nodes automatically when a member is dragged.</p>
        </div>
      </div>
    </motion.aside>
  );
}
