import { memo } from "react";
import { Handle, Position, type NodeProps, type EdgeProps, BaseEdge, EdgeLabelRenderer, getBezierPath } from "@xyflow/react";
import { Button, Chip } from "@heroui/react";
import CirclePlay from "@gravity-ui/icons/CirclePlay";
import CirclePause from "@gravity-ui/icons/CirclePause";
import Ellipsis from "@gravity-ui/icons/Ellipsis";
import type { CaeliaNode, Link } from "../types";
import { useStore } from "../store";
import { api } from "../api";

export function stateColor(state: string): string {
  switch (state) {
    case "running": case "up": return "#1a7f37";
    case "starting": case "stopping": case "provisioning": return "#b7791f";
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

function usePower() {
  const toast = useStore((s) => s.toast);
  const setWorkspace = useStore((s) => s.setWorkspace);
  const refresh = async () => {
    const ws = await api.workspace();
    setWorkspace(ws);
  };
  return { toast, refresh };
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="row">
      <span className="k">{k}</span>
      <span className="v">{v}</span>
    </div>
  );
}

export const VMNode = memo(({ data, selected }: NodeProps) => {
  const node = (data as NodeData).node;
  const connected = (data as NodeData).connected;
  const telemetry = useStore((s) => s.telemetry[node.uid]);
  const { toast, refresh } = usePower();
  const isOn = node.observed_state === "running";
  const linkedCount = node.ports.filter((p) => connected[p.port_id]).length;

  const act = async (action: string) => {
    try {
      toast(`${node.name}: ${action}...`);
      await api.power(node.uid, action);
      await refresh();
    } catch (e: any) {
      toast(e.message, "error");
    }
  };

  return (
    <div className={`caelia-node ${selected ? "selected" : ""}`}>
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
          aria-label={isOn ? `Matikan ${node.name}` : `Hidupkan ${node.name}`}
          className="cursor-pointer rounded-md p-1 text-neutral-500 hover:bg-neutral-100"
          onClick={(e) => { e.stopPropagation(); void act(isOn ? "shutdown" : "start"); }}
        >
          {isOn ? <CirclePause className="size-4" /> : <CirclePlay className="size-4" />}
        </button>
      </div>
      <div className="px-3 pb-1">
        <Row k="Profile" v={node.profile} />
        <Row k="CPU / RAM" v={`${node.cpu} · ${node.ram_mb} MB`} />
        <Row k="Ports" v={`${node.ports.length} (${linkedCount} connected)`} />
        {telemetry && isOn ? (
          <Row k="RAM terpakai" v={`${telemetry.ram_mb} MB${telemetry.guest_agent ? " · qga" : ""}`} />
        ) : null}
      </div>
      <div className="flex items-center justify-between px-3 pb-2.5 pt-1">
        <Chip size="sm" variant="soft" style={{ background: "#f4f4f4" }}>
          <span style={{ color: stateColor(node.observed_state) }}>●</span>&nbsp;{node.observed_state}
        </Chip>
        {node.type === "custom" ? <Chip size="sm" variant="soft" color="warning">custom</Chip> : null}
        {node.locked ? <Chip size="sm" variant="soft">hw locked</Chip> : null}
      </div>
      {node.ports.map((p, i) => (
        <Handle
          key={p.port_id}
          id={p.port_id}
          type="source"
          position={Position.Right}
          className={`handle-dot ${connected[p.port_id] ? "connected" : ""}`}
          style={{ top: `${28 + (i * 52) / Math.max(1, node.ports.length)}%` }}
        />
      ))}
    </div>
  );
});
VMNode.displayName = "VMNode";

export const PassiveNode = memo(({ data, selected }: NodeProps) => {
  const node = (data as NodeData).node;
  const connected = (data as NodeData).connected;
  const off = node.power === "off";
  return (
    <div className={`caelia-node ${selected ? "selected" : ""}`} style={{ opacity: off ? 0.65 : 1 }}>
      <div className="flex items-center gap-2 px-3 pt-2.5">
        <TypeIcon node={node} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{node.name}</span>
        <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: off ? "#8a8a8a" : "#1a7f37" }} />
      </div>
      <div className="px-3 pb-1">
        <Row k="Media" v={node.media_profile ?? "-"} />
        <Row k="Rx" v={node.rx_dbm ? `${node.rx_dbm} dBm` : "-"} />
        <Row k="Ports" v={`${node.ports.length} (${node.ports.filter((p) => connected[p.port_id]).length} connected)`} />
      </div>
      <div className="flex items-center justify-between px-3 pb-2.5 pt-1">
        <Chip size="sm" variant="soft" style={{ background: "#f4f4f4" }}>
          <span style={{ color: off ? "#8a8a8a" : "#1a7f37" }}>●</span>&nbsp;{off ? "power off" : "power on"}
        </Chip>
        <span className="text-[10px] text-neutral-400">pasif · 0 MB RAM</span>
      </div>
      {node.ports.map((p, i) => (
        <Handle
          key={p.port_id}
          id={p.port_id}
          type="source"
          position={Position.Right}
          className={`handle-dot ${connected[p.port_id] ? "connected" : ""}`}
          style={{ top: `${30 + i * 34}%` }}
        />
      ))}
    </div>
  );
});
PassiveNode.displayName = "PassiveNode";

export const RackNode = memo(({ data, selected }: NodeProps) => {
  const rack = (data as any).rack;
  return (
    <div className={`rack-node size-full ${selected ? "selected" : ""}`} style={selected ? { outline: "1.5px solid #111111" } : undefined}>
      <div className="flex items-center gap-2 px-3 pt-2">
        <Ellipsis className="size-4 text-neutral-400" aria-hidden />
        <span className="text-[12px] font-semibold text-neutral-700">{rack.name}</span>
        <span className="text-[10px] text-neutral-400">{rack.node_ids.length} node</span>
      </div>
    </div>
  );
});
RackNode.displayName = "RackNode";

export const ShapeNode = memo(({ data, selected }: NodeProps) => {
  const shape = (data as any).shape;
  if (shape.kind === "text") {
    return <div className={`px-1 text-[13px] font-medium ${selected ? "outline-1 outline-black" : ""}`}>{shape.text || "Text"}</div>;
  }
  return (
    <div
      className={`shape-node ${selected ? "selected" : ""}`}
      style={{
        width: shape.width ?? 180, height: shape.height ?? 110,
        border: `1.5px solid ${shape.color ?? "#111111"}`,
        background: "rgba(255,255,255,.5)",
        outline: selected ? "1.5px solid #111111" : undefined,
      }}
    >
      {shape.text ? <div className="px-2 pt-1.5 text-[12px]">{shape.text}</div> : null}
    </div>
  );
});
ShapeNode.displayName = "ShapeNode";

interface EdgeData { link: Link; srcLabel: string; dstLabel: string; [key: string]: unknown }

export function LinkEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected }: EdgeProps) {
  const link = (data as EdgeData).link;
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const color =
    link.state === "up" ? "#111111" :
    link.state === "degraded" ? "#d97706" :
    link.state === "flapping" || link.state === "los" ? "#c0392b" : "#b5b5b5";
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        style={{
          stroke: color,
          strokeWidth: selected ? 2.5 : 1.5,
          strokeDasharray: link.state === "down" ? "5 5" : link.state === "flapping" ? "4 3" : undefined,
        }}
      />
      {selected ? (
        <EdgeLabelRenderer>
          <div
            className="pointer-events-none absolute rounded-md bg-white px-2 py-0.5 text-[11px] shadow-sm"
            style={{ transform: `translate(-50%, -130%) translate(${labelX}px, ${labelY}px)` }}
          >
            {(data as EdgeData).srcLabel} ↔ {(data as EdgeData).dstLabel} · {link.media.profile} · {link.state}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}
