import { memo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Handle, Position, NodeResizer, useViewport, useStore as useFlowStore, type NodeProps, type EdgeProps, BaseEdge, EdgeLabelRenderer, getBezierPath } from "@xyflow/react";
import { motion } from "framer-motion";
import { Chip } from "@heroui/react";
import CirclePlay from "@gravity-ui/icons/CirclePlay";
import CirclePause from "@gravity-ui/icons/CirclePause";
import Ellipsis from "@gravity-ui/icons/Ellipsis";
import Lock from "@gravity-ui/icons/Lock";
import type { CaeliaNode, Link } from "../types";
import { useStore } from "../store";
import { api } from "../api";
import { ConfirmModal, type ConfirmRequest } from "./Modals";

export function stateColor(state: string): string {
  switch (state) {
    case "running": case "up": return "#1a7f37";
    case "starting": case "stopping": case "provisioning": case "paused": return "#b7791f";
    case "crashed": case "error": case "los": return "#c0392b";
    case "flapping": case "degraded": return "#d97706";
    case "frozen": return "#2563eb";
    default: return "#8a8a8a";
  }
}

function TypeIcon({ node }: { node: CaeliaNode }) {
  const label =
    node.type === "router" ? "R" :
    node.type === "switch" ? "S" :
    node.type === "compute" ? "C" :
    node.type === "passive" ? "P" : "X";
  return (
    <span
      aria-hidden
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-[11px] font-bold text-white"
      style={{ background: stateColor(node.observed_state) }}
    >
      {label}
    </span>
  );
}

interface NodeData {
  node: CaeliaNode;
  connected: Record<string, boolean>;
  [key: string]: unknown;
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="row">
      <span className="k">{k}</span>
      <span className="v">{v}</span>
    </div>
  );
}

export function portHandleClass(kind: string): string {
  switch (kind) {
    case "sfp": return "handle-sfp";
    case "sfp+": return "handle-sfpplus";
    case "combo": return "handle-combo";
    case "rj11": case "coax": return "handle-diamond";
    default: return "";
  }
}

function PortHandles({ node, connected }: { node: CaeliaNode; connected: Record<string, boolean> }) {
  return (
    <>
      {(node.ports ?? []).map((p, i) => {
        const top = `${18 + (i * 64) / Math.max(1, (node.ports?.length ?? 1) - 1 || 1)}%`;
        const cls = `handle-dot ${portHandleClass(p.kind)} ${connected[p.port_id] ? "connected" : ""}`;
        return (
          <span key={p.port_id}>
            <Handle id={p.port_id} type="target" position={Position.Left} className={cls} style={{ top }} />
            <Handle id={p.port_id} type="source" position={Position.Right} className={cls} style={{ top }} />
          </span>
        );
      })}
    </>
  );
}

export const VMNode = memo(({ data, selected }: NodeProps) => {
  const node = (data as NodeData).node;
  const connected = (data as NodeData).connected;
  const telemetry = useStore((s) => s.telemetry[node.uid]);
  const toast = useStore((s) => s.toast);
  const setWorkspace = useStore((s) => s.setWorkspace);
  const isOn = node.observed_state === "running";
  const linkedCount = (node.ports ?? []).filter((p) => connected[p.port_id]).length;

  const act = async (action: string) => {
    try {
      await api.power(node.uid, action);
      setWorkspace(await api.workspace());
    } catch (e: any) {
      toast(e.message, "error");
    }
  };

  return (
    <motion.div
      className={`caelia-node ${selected ? "selected" : ""}`}
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
    >
      <div className="flex items-center gap-2 px-3 pt-2.5">
        <TypeIcon node={node} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{node.name}</span>
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full"
          style={{ background: stateColor(node.observed_state) }}
          title={node.observed_state}
        />
        <button
          type="button"
          aria-label={isOn ? `Shutdown ${node.name}` : `Start ${node.name}`}
          className="cursor-pointer rounded-md p-1 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); void act(isOn ? "shutdown" : "start"); }}
        >
          {isOn ? <CirclePause className="size-4" /> : <CirclePlay className="size-4" />}
        </button>
      </div>
      <div className="px-3 pb-1">
        <Row k="Profile" v={node.profile} />
        <Row k="CPU / RAM" v={`${node.cpu} · ${node.ram_mb} MB`} />
        <Row k="Ports" v={`${(node.ports ?? []).length} (${linkedCount} connected)`} />
        {telemetry && isOn ? (
          <Row k="RAM used" v={`${telemetry.ram_mb} MB${telemetry.guest_agent ? " · qga" : ""}`} />
        ) : null}
      </div>
      <div className="flex items-center justify-between px-3 pb-2.5 pt-1">
        <Chip size="sm" variant="soft" style={{ background: "rgba(127,127,127,.14)" }}>
          <span style={{ color: stateColor(node.observed_state) }}>●</span>&nbsp;{node.observed_state}
        </Chip>
        {node.type === "custom" ? <Chip size="sm" variant="soft" color="warning">custom</Chip> : null}
        {node.locked ? (
          <span className="inline-flex items-center gap-1 text-[10px] text-neutral-400" title="Hardware locked" aria-label="Hardware locked">
            <Lock className="size-3.5" aria-hidden />
          </span>
        ) : null}
      </div>
      <PortHandles node={node} connected={connected} />
    </motion.div>
  );
});
VMNode.displayName = "VMNode";

export const PassiveNode = memo(({ data, selected }: NodeProps) => {
  const node = (data as NodeData).node;
  const connected = (data as NodeData).connected;
  const off = node.power === "off";
  return (
    <motion.div
      className={`caelia-node ${selected ? "selected" : ""}`}
      style={{ opacity: off ? 0.65 : 1 }}
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: off ? 0.65 : 1, scale: 1 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
    >
      <div className="flex items-center gap-2 px-3 pt-2.5">
        <TypeIcon node={node} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{node.name}</span>
        <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: off ? "#8a8a8a" : "#1a7f37" }} />
      </div>
      <div className="px-3 pb-1">
        <Row k="Media" v={node.media_profile ?? "-"} />
        <Row k="Rx" v={node.rx_dbm ? `${node.rx_dbm} dBm` : "-"} />
        <Row k="Ports" v={`${node.ports.length} (${(node.ports ?? []).filter((p) => connected[p.port_id]).length} connected)`} />
      </div>
      <div className="flex items-center justify-between px-3 pb-2.5 pt-1">
        <Chip size="sm" variant="soft" style={{ background: "rgba(127,127,127,.14)" }}>
          <span style={{ color: off ? "#8a8a8a" : "#1a7f37" }}>●</span>&nbsp;{off ? "power off" : "power on"}
        </Chip>
        <span className="text-[10px] text-neutral-400">passive · 0 MB RAM</span>
      </div>
      <PortHandles node={node} connected={connected} />
    </motion.div>
  );
});
PassiveNode.displayName = "PassiveNode";

function withAlpha(hex: string, alpha: number): string {
  if (/^#[0-9a-f]{6}$/i.test(hex)) return hex + Math.round(alpha * 255).toString(16).padStart(2, "0");
  return hex;
}

const RACK_COLORS = ["#64748b", "#2563eb", "#7c3aed", "#db2777", "#dc2626", "#ea580c", "#16a34a", "#0d9488"];

export const RackNode = memo(({ data, selected, id }: NodeProps) => {
  const rack = (data as any).rack;
  const toast = useStore((s) => s.toast);
  const setWorkspace = useStore((s) => s.setWorkspace);
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(rack.name);
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const viewport = useViewport();
  const domNode = useFlowStore((s) => s.domNode);
  const liveX = useFlowStore((s) => s.nodes.find((n) => n.id === id)?.position?.x as number | undefined);
  const liveY = useFlowStore((s) => s.nodes.find((n) => n.id === id)?.position?.y as number | undefined);
  const [customColor, setCustomColor] = useState("#888888");

  const refresh = async () => setWorkspace(await api.workspace());
  const act = async (fn: () => Promise<unknown>, okMsg?: string) => {
    try {
      await fn();
      if (okMsg) toast(okMsg, "success");
      await refresh();
    } catch (e: any) {
      toast(e.message, "error");
    }
    setOpen(false);
    setRenaming(false);
  };
  const itemCls = "flex w-full cursor-pointer items-center rounded-xl px-3 py-2 text-left text-[13px] hover:bg-neutral-100 dark:hover:bg-neutral-800";
  const setRackColor = (color: string) => act(async () => {
    const wsNow = await api.workspace();
    const cur = wsNow.racks.find((r: any) => r.id === rack.id);
    if (cur) await api.rackBounds(rack.id, { x: cur.x, y: cur.y, width: cur.width, height: cur.height, color });
  }, color ? "Group color updated" : "Group color reset");


  // "..." button + menu are portalled to <body> above every canvas node
  // (child nodes dragged over the rack header can never cover them), but
  // positioned and scaled in flow coordinates so zoom-in/out looks
  // exactly like rendering inside the rack node. zIndex 35 sits above
  // canvas chrome (30) but below inspector panels (40), modals and the
  // context menu (50), toasts (60), and the fullscreen TTY (100) — the
  // rack menu must never cover popups, alerts, or panels.
  const rackPosX = liveX ?? rack.x;
  const rackPosY = liveY ?? rack.y;
  let menuPortal: ReactNode = null;
  if (domNode) {
    const paneRect = domNode.getBoundingClientRect();
    const menuLeft = paneRect.left + viewport.x + (rackPosX + 12) * viewport.zoom;
    const menuTop = paneRect.top + viewport.y + (rackPosY + 8) * viewport.zoom;
    menuPortal = createPortal(
      <div style={{ position: "fixed", left: menuLeft, top: menuTop, zIndex: 35, transform: `scale(${viewport.zoom})`, transformOrigin: "top left" }}>
        <div className="relative" onPointerDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            aria-label={`Actions for rack ${rack.name}`}
            aria-haspopup="menu"
            aria-expanded={open}
            className="cursor-pointer rounded-md bg-white/70 p-1 text-neutral-500 shadow-sm hover:bg-neutral-100 dark:bg-neutral-800/70 dark:text-neutral-300 dark:hover:bg-neutral-800"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
          >
            <Ellipsis className="size-4" aria-hidden />
          </button>
          {open ? (
        <motion.div
          initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.12 }}
          className="absolute left-0 top-full z-50 mt-1 w-56 rounded-2xl border border-neutral-200/80 bg-white p-1.5 shadow-2xl dark:border-neutral-800 dark:bg-neutral-900"
          role="menu" aria-label={`Rack ${rack.name} actions`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {renaming ? (
            <div className="space-y-1.5 p-1.5">
              <input
                aria-label="Rack name"
                autoFocus
                className="w-full rounded-lg border border-neutral-200 px-2 py-1.5 text-[13px] dark:border-neutral-700 dark:bg-neutral-800"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) void act(() => api.renameRack(rack.id, name.trim()), "Rack renamed"); }}
              />
              <div className="flex gap-1.5">
                <button type="button" className={`${itemCls} justify-center bg-neutral-900 text-white hover:bg-neutral-700 dark:bg-white dark:text-neutral-900`} onClick={() => { if (name.trim()) void act(() => api.renameRack(rack.id, name.trim()), "Rack renamed"); }}>Save name</button>
                <button type="button" className={`${itemCls} justify-center`} onClick={() => { setRenaming(false); setName(rack.name); }}>Cancel</button>
              </div>
            </div>
          ) : (
            <>
              <button type="button" role="menuitem" className={itemCls} onClick={() => { setRenaming(true); setName(rack.name); }}>Rename</button>
              <button type="button" role="menuitem" className={itemCls} onClick={() => void act(() => api.batchPower(rack.node_ids, "start"), `Turned on ${rack.node_ids.length} nodes`)}>Turn on all</button>
              <button type="button" role="menuitem" className={itemCls} onClick={() => void act(() => api.batchPower(rack.node_ids, "shutdown"), `Shut down ${rack.node_ids.length} nodes`)}>Shutdown all</button>
              <button type="button" role="menuitem" className={itemCls} onClick={() => void act(() => api.batchPower(rack.node_ids, "force_off"), `Cut power to ${rack.node_ids.length} nodes`)}>Cut power all</button>
              <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Group color</p>
              <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2">
                {RACK_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Group color ${c}`}
                    title={c}
                    className={`size-6 cursor-pointer rounded-full border ${(rack.color || "") === c ? "ring-2 ring-neutral-900 ring-offset-1 dark:ring-neutral-100" : "border-neutral-300 dark:border-neutral-600"}`}
                    style={{ background: c }}
                    onClick={() => void setRackColor(c)}
                  />
                ))}
                <label
                  className="relative size-6 cursor-pointer overflow-hidden rounded-full border border-neutral-300 dark:border-neutral-600"
                  title="Custom color"
                  style={{ background: "conic-gradient(#ef4444, #f59e0b, #84cc16, #06b6d4, #6366f1, #d946ef, #ef4444)" }}
                >
                  <input
                    type="color"
                    aria-label="Custom group color"
                    className="absolute inset-0 size-full cursor-pointer opacity-0"
                    value={rack.color && /^#[0-9a-f]{6}$/i.test(rack.color) ? rack.color : customColor}
                    onChange={(e) => setCustomColor(e.target.value)}
                    onBlur={(e) => { if (e.target.value !== (rack.color || "")) void setRackColor(e.target.value); }}
                  />
                </label>
                {rack.color ? (
                  <button type="button" className="cursor-pointer rounded-md px-1.5 py-1 text-[11px] text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800" onClick={() => void setRackColor("")}>
                    Default
                  </button>
                ) : null}
              </div>
              <div className="mx-2 my-1 h-px bg-neutral-100 dark:bg-neutral-800" />
              <button type="button" role="menuitem" className={itemCls} onClick={() => void act(() => api.ungroupRack(rack.id), "Group released, nodes kept")}>Ungroup</button>
              <button
                type="button" role="menuitem"
                className={`${itemCls} text-red-600`}
                onClick={() => {
                  setOpen(false);
                  setConfirmReq({
                    title: "Delete this group?",
                    message: `Rack ${rack.name} and all its ${rack.node_ids.length} node(s) will be permanently deleted. Shut the nodes down first if they are running.`,
                    confirmLabel: "Delete group",
                    run: async () => {
                      await act(async () => {
                        const wsNow = await api.workspace();
                        const live = rack.node_ids.filter((uid: string) => {
                          const n = wsNow.nodes.find((x: any) => x.uid === uid);
                          return n && (n.observed_state === "running" || n.observed_state === "paused" || n.observed_state === "starting");
                        });
                        if (live.length > 0) {
                          throw new Error("Shut down all nodes in this rack before deleting the group");
                        }
                        for (const uid of rack.node_ids) {
                          await api.deleteNode(uid);
                        }
                        await api.ungroupRack(rack.id).catch(() => undefined);
                      }, "Group and its nodes deleted");
                    },
                  });
                }}
              >
                Delete group
              </button>
            </>
          )}
        </motion.div>
      ) : null}
        </div>
      </div>,
      document.body,
    );
  }

  return (
    <div className="rack-node relative size-full" style={{ ...(selected ? { outline: "1.5px solid currentColor" } : {}), ...(rack.color ? { borderColor: rack.color, background: withAlpha(rack.color, 0.1) } : {}) }}>
      <NodeResizer
        isVisible={!!selected}
        minWidth={280}
        minHeight={190}
        onResizeEnd={(_, params) => {
          void (async () => {
            try {
              const wsNow = await api.workspace();
              const cur = wsNow.racks.find((r: any) => r.id === rack.id);
              if (cur) {
                await api.rackBounds(rack.id, { x: cur.x, y: cur.y, width: params.width, height: params.height });
                setWorkspace(await api.workspace());
              }
            } catch (e: any) { toast(e.message, "error"); }
          })();
        }}
      />
      <div className="flex h-8 items-center gap-1.5 pl-11 pr-3 pt-2">
        <span className="text-[12px] font-semibold">{rack.name}</span>
        <span className="text-[10px] opacity-60">{rack.node_ids.length} nodes</span>
      </div>
      {/* The "..." button + menu live in a NodeToolbar (portalled above all
          canvas nodes) so child nodes dragged over the rack header can
          never cover or steal clicks from the menu. Offsets place the
          button at the rack's top-left inside corner. */}
      {menuPortal}
      <ConfirmModal request={confirmReq} onClose={() => setConfirmReq(null)} />

    </div>
  );
});
RackNode.displayName = "RackNode";

export const ShapeNode = memo(({ data, selected }: NodeProps) => {
  const shape = (data as any).shape;
  const toast = useStore((s) => s.toast);
  const setWorkspace = useStore((s) => s.setWorkspace);
  if (shape.kind === "text") {
    return <div className={`px-1 text-[13px] font-medium whitespace-pre-wrap ${selected ? "outline-1 outline-current" : ""}`}>{shape.text || "Text"}</div>;
  }
  const resizer = (
    <NodeResizer
      isVisible={!!selected}
      minWidth={60}
      minHeight={40}
      onResizeEnd={(_, params) => {
        void (async () => {
          try {
            await api.upsertShape({ ...shape, width: Math.round(params.width), height: Math.round(params.height) });
            setWorkspace(await api.workspace());
          } catch (e: any) { toast(e.message, "error"); }
        })();
      }}
    />
  );
  if (shape.kind === "note") {
    return (
      <>
        {resizer}
        <div
          className="size-full rounded-lg p-3 shadow-sm"
          style={{
            background: shape.color || "#fef3c7",
            color: "#44403c",
            outline: selected ? "1.5px solid #111111" : undefined,
          }}
        >
          <div className="text-[12px] leading-snug whitespace-pre-wrap break-words">{shape.text || "Note"}</div>
        </div>
      </>
    );
  }
  const borderStyle = ["solid", "dashed", "dotted"].includes(shape.border_style) ? shape.border_style : "solid";
  return (
    <>
      {resizer}
      <div
        className="shape-node size-full"
        style={{
          border: `1.5px ${borderStyle} ${shape.color ?? "#111111"}`,
          background: shape.bg_color || undefined,
          outline: selected ? "1.5px solid currentColor" : undefined,
        }}
      >
        {shape.text ? <div className="px-2 pt-1.5 text-[12px] whitespace-pre-wrap">{shape.text}</div> : null}
      </div>
    </>
  );
});
ShapeNode.displayName = "ShapeNode";

interface EdgeData { link: Link; srcLabel: string; dstLabel: string; [key: string]: unknown }

export function LinkEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected }: EdgeProps) {
  const link = (data as EdgeData).link;
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const stateColor =
    link.state === "up" ? "#111111" :
    link.state === "degraded" ? "#d97706" :
    link.state === "flapping" || link.state === "los" ? "#c0392b" : "#b5b5b5";
  const color = link.color || stateColor;
  // End labels sit near each endpoint (about 14% and 86% along the cable).
  const lx1 = sourceX + (targetX - sourceX) * 0.14;
  const ly1 = sourceY + (targetY - sourceY) * 0.14;
  const lx2 = sourceX + (targetX - sourceX) * 0.86;
  const ly2 = sourceY + (targetY - sourceY) * 0.86;
  const labelCls = "pointer-events-none absolute rounded-full border border-neutral-200/70 bg-white/90 px-1.5 py-px text-[10px] font-medium text-neutral-600 shadow-sm dark:border-neutral-700 dark:bg-neutral-900/90 dark:text-neutral-300";
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        style={{
          stroke: color,
          strokeWidth: selected ? 2.5 : 1.8,
          strokeDasharray: link.state === "down" ? "5 5" : link.state === "flapping" ? "4 3" : undefined,
        }}
      />
      <EdgeLabelRenderer>
        <div className={labelCls} style={{ transform: `translate(-50%, -50%) translate(${lx1}px, ${ly1}px)` }}>
          {(data as EdgeData).srcLabel}
        </div>
        <div className={labelCls} style={{ transform: `translate(-50%, -50%) translate(${lx2}px, ${ly2}px)` }}>
          {(data as EdgeData).dstLabel}
        </div>
        {selected ? (
          <div
            className="pointer-events-none absolute rounded-md bg-white px-2 py-0.5 text-[11px] text-neutral-800 shadow-sm dark:bg-neutral-800 dark:text-neutral-100"
            style={{ transform: `translate(-50%, -130%) translate(${labelX}px, ${labelY}px)` }}
          >
            {(data as EdgeData).srcLabel} ↔ {(data as EdgeData).dstLabel} · {link.media.profile} · {link.state}
          </div>
        ) : null}
      </EdgeLabelRenderer>
    </>
  );
}
