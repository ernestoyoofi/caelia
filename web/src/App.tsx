import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  MiniMap,
  useNodesState,
  useReactFlow,
  useEdgesState,
  type Node,
  type Edge,
  type Connection,
} from "@xyflow/react";
import { AnimatePresence, motion } from "framer-motion";
import { Button, Spinner } from "@heroui/react";
import CirclePlus from "@gravity-ui/icons/CirclePlus";
import { FaFont, FaNoteSticky, FaRegSquare } from "react-icons/fa6";
import Gear from "@gravity-ui/icons/Gear";
import ArrowRightFromLine from "@gravity-ui/icons/ArrowRightFromLine";
import { api, bindEventsSocket, eventsWsUrl, getToken, sendDragPositions, setToken, ApiError } from "./api";
import { linkSpeedCap, mediaInfo, portsCompatible } from "./cabling";
import { useStore } from "./store";
import { VMNode, PassiveNode, RackNode, ShapeNode, LinkEdge } from "./components/NodeCard";
import { Inspector } from "./components/Inspector";
import { ConfirmModal, CreateNodeModal, ConfigSheet, TerminalModal, type ConfirmRequest } from "./components/Modals";
import type { Workspace } from "./types";

const nodeTypes = { vm: VMNode, passive: PassiveNode, rack: RackNode, shape: ShapeNode };
const edgeTypes = { link: LinkEdge };

const TOUR_STEPS = [
  "Welcome to Caelia. Use New Node in the top-left to create your first node. There are three main kinds: router, switch, and machine.",
  "Create two machine nodes (Alpine). Optionally use the Machine Wizard for username, password, DNS, and a static IP.",
  "Click the first node, scroll to Ports and cabling, then click New cable network on ethernet 1.",
  "Click the second node and choose its port (eth0 or eth1) with Connect here. You can also drag a cable from port dot to port dot.",
  "Click either node and press Open Console Machine to open the QEMU serial terminal.",
  "In the Alpine console, set a static IP if you did not use the wizard, for example: ip addr add 192.168.1.1/24 dev eth0, then ip link set eth0 up.",
  "Ping both ways between the two nodes. The link works when both reply.",
];

function SunIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <circle cx="12" cy="12" r="4" fill="currentColor" stroke="none" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}
function MoonIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
    </svg>
  );
}
function SystemIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden>
      <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" />
    </svg>
  );
}

// Merge server snapshots into React Flow-owned nodes/edges without dropping
// internal fields (measured, handle bounds, dragging, selected). Replacing
// whole objects mid-gesture makes React Flow and the parent fight over the
// same nodes, which surfaces as React error #185 during drags.
function mergeFlowNodes(prev: Node[], incoming: Node[]): Node[] {
  if (prev.length === incoming.length && prev.every((n, i) => {
    const m = incoming[i];
    return n.id === m.id && n.type === m.type && n.position.x === m.position.x && n.position.y === m.position.y &&
      JSON.stringify(n.data) === JSON.stringify(m.data);
  })) {
    return prev;
  }
  const byId = new Map(prev.map((n) => [n.id, n]));
  return incoming.map((n) => {
    const o = byId.get(n.id);
    return o ? { ...o, type: n.type, position: n.position, data: n.data, width: n.width, height: n.height, zIndex: n.zIndex } : n;
  });
}

function mergeFlowEdges(prev: Edge[], incoming: Edge[]): Edge[] {
  if (prev.length === incoming.length && prev.every((e, i) => {
    const m = incoming[i];
    return e.id === m.id && e.source === m.source && e.target === m.target &&
      e.sourceHandle === m.sourceHandle && e.targetHandle === m.targetHandle &&
      JSON.stringify(e.data) === JSON.stringify(m.data);
  })) {
    return prev;
  }
  const byId = new Map(prev.map((e) => [e.id, e]));
  return incoming.map((e) => {
    const o = byId.get(e.id);
    return o ? { ...o, source: e.source, target: e.target, sourceHandle: e.sourceHandle, targetHandle: e.targetHandle, data: e.data, type: e.type } : e;
  });
}

function LogoMark() {
  return (
    <div className="mx-auto flex size-12 items-center justify-center rounded-2xl border border-neutral-200 bg-white dark:border-neutral-700 dark:bg-neutral-900" aria-hidden>
      <svg width="26" height="26" viewBox="0 0 26 26" fill="none">
        <circle cx="13" cy="13" r="8.5" stroke="#111111" strokeWidth="2.4" strokeDasharray="2.2 3.1" strokeLinecap="round" className="dark:stroke-neutral-100" style={{ stroke: "currentColor" }} />
        <circle cx="13" cy="13" r="2.2" fill="currentColor" />
      </svg>
    </div>
  );
}

const authInputCls = "w-full rounded-xl border border-neutral-200 bg-white px-3.5 py-2.5 text-[14px] outline-none transition focus:border-neutral-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100";

export default function App() {
  const user = useStore((s) => s.user);
  const setUser = useStore((s) => s.setUser);
  const loading = useStore((s) => s.loading);
  const setLoading = useStore((s) => s.setLoading);
  const setWorkspace = useStore((s) => s.setWorkspace);
  const setError = useStore((s) => s.setError);
  const toast = useStore((s) => s.toast);
  const themeMode = useStore((s) => s.theme);
  const resolvedTheme = useStore((s) => s.resolvedTheme);
  const [setupNeeded, setSetupNeeded] = useState<boolean | null>(null);

  // Resolve system/light/dark into an effective theme and keep it in sync
  // with the OS setting while in system mode.
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const r = themeMode === "system" ? (mq.matches ? "dark" : "light") : themeMode;
      useStore.getState().setResolvedTheme(r);
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [themeMode]);

  const refresh = useCallback(async () => {
    try {
      const raw = (await api.workspace()) as Workspace;
      const ws: Workspace = {
        ...raw,
        nodes: (raw.nodes ?? []).map((n) => ({ ...n, ports: n.ports ?? [] })),
        links: raw.links ?? [],
        racks: raw.racks ?? [],
        shapes: raw.shapes ?? [],
      };
      setWorkspace(ws);
    } catch (e: any) {
      setError(e.message ?? String(e));
    }
  }, [setWorkspace, setError]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const st = await api.setupStatus();
        if (cancelled) return;
        setSetupNeeded(st.needed);
        if (st.needed) { setLoading(false); return; }
      } catch { /* fall through to normal session check */ }
      try {
        const me = await api.me();
        if (!cancelled) setUser(me.username);
      } catch {
        if (!cancelled) { setUser(null); setLoading(false); }
      }
    })();
    return () => { cancelled = true; };
  }, [setUser, setLoading]);

  useEffect(() => {
    if (!user) return;
    void refresh();
  }, [user, refresh]);

  const workspace = useStore((s) => s.workspace);
  useEffect(() => {
    if (workspace && workspace.nodes.length === 0 && workspace.shapes.length === 0) {
      if (localStorage.getItem("caelia_tour_seen") !== "1" && useStore.getState().tourStep < 0) {
        useStore.getState().setTourStep(0);
      }
    }
  }, [workspace]);

  const prevNet = useRef(new Map<string, { rx: number; tx: number; t: number }>());
  useEffect(() => {
    if (!user) return;
    let closed = false;
    let retry: ReturnType<typeof setTimeout>;
    let sock: WebSocket | null = null;
    const connect = () => {
      sock = new WebSocket(eventsWsUrl());
      bindEventsSocket(sock);
      sock.onmessage = (e) => {
        try {
          const msg = JSON.parse(String(e.data));
          if (msg.type === "presence") {
            useStore.getState().setOnlineCount(msg.online ?? 1);
          } else if (msg.type === "snapshot") {
            if (typeof msg.workspace.online === "number") useStore.getState().setOnlineCount(msg.workspace.online);
            // Merge defensively: keep profiles/host from REST if a snapshot lacks them.
            const prev = useStore.getState().workspace;
            setWorkspace({
              ...msg.workspace,
              nodes: (msg.workspace.nodes ?? []).map((n: any) => ({ ...n, ports: n.ports ?? [] })),
              links: msg.workspace.links ?? prev?.links ?? [],
              racks: msg.workspace.racks ?? prev?.racks ?? [],
              shapes: msg.workspace.shapes ?? prev?.shapes ?? [],
              profiles: msg.workspace.profiles ?? prev?.profiles ?? [],
              host: msg.workspace.host ?? prev?.host,
            });
          } else if (msg.type === "dragpos") {
            useStore.getState().setDragPos(msg.positions ?? []);
          } else if (msg.type === "telemetry") {
            const st = useStore.getState();
            st.setTelemetry(msg.uid, msg.telemetry);
            const now = Date.now();
            const prev = prevNet.current.get(msg.uid);
            let rxRate = 0, txRate = 0;
            if (prev) {
              const dt = (now - prev.t) / 1000;
              if (dt > 0) {
                rxRate = Math.max(0, (msg.telemetry.rx_bytes - prev.rx) / dt);
                txRate = Math.max(0, (msg.telemetry.tx_bytes - prev.tx) / dt);
              }
            }
            prevNet.current.set(msg.uid, { rx: msg.telemetry.rx_bytes, tx: msg.telemetry.tx_bytes, t: now });
            st.pushHistory(msg.uid, { t: now, cpu: msg.telemetry.cpu_percent ?? 0, ram: msg.telemetry.ram_mb ?? 0, rxRate, txRate });
          } else if (msg.type === "event") {
            const ev = msg.event;
            const silentKinds = new Set(["link_flap", "node_moved", "rack_moved"]);
            const errorKinds = new Set(["node_crashed", "node_error", "export_failed", "wizard_error", "auto_restart_failed"]);
            if (!silentKinds.has(ev.kind)) {
              toast(ev.message, errorKinds.has(ev.kind) ? "error" : "info");
            }
            void refresh();
          } else if (msg.type === "link") {
            void refresh();
          }
        } catch { /* ignore malformed messages */ }
      };
      sock.onclose = () => { bindEventsSocket(null); if (!closed) retry = setTimeout(connect, 2000); };
      sock.onerror = () => { try { sock?.close(); } catch { /* noop */ } };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      bindEventsSocket(null);
      try { sock?.close(); } catch { /* noop */ }
    };
  }, [user, refresh, setWorkspace, toast]);

  const wrapClass = resolvedTheme === "dark" ? "dark " : "";

  if (setupNeeded) {
    return (
      <div className={`${wrapClass}flex h-full items-center justify-center px-4 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100`}>
        <Setup onOk={(u) => { setSetupNeeded(false); setUser(u); }} />
      </div>
    );
  }

  if (!user) {
    if (loading && getToken()) {
      return (
        <main className="flex h-full items-center justify-center">
          <Spinner /> <span className="ml-3 text-sm text-neutral-500">Restoring session...</span>
        </main>
      );
    }
    return (
      <div className={`${wrapClass}flex h-full items-center justify-center px-4 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100`}>
        <Login onOk={(u) => setUser(u)} />
      </div>
    );
  }

  return (
    <div className={`${wrapClass}h-full text-neutral-900 dark:text-neutral-100`} style={{ background: resolvedTheme === "dark" ? "#0a0a0b" : "#eeeeee" }}>
      <ReactFlowProvider>
        <Canvas onChanged={refresh} />
      </ReactFlowProvider>
      <Inspector onChanged={refresh} />
      <Tour />
      <Toasts />
      <CreateNodeModal onChanged={refresh} />
      <ConfigSheet onChanged={refresh} />
      <TerminalModal />
    </div>
  );
}

function Setup({ onOk }: { onOk: (u: string) => void }) {
  const [key, setKey] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setErr("");
    if (password !== confirm) { setErr("Password confirmation does not match."); return; }
    if (password.length < 8) { setErr("Password must be at least 8 characters."); return; }
    setBusy(true);
    try {
      const r = await api.setup(key, username, password);
      setToken(r.token);
      onOk(r.username);
    } catch (e: any) {
      setErr(e instanceof ApiError && e.status === 429 ? e.message : "Setup failed. Check the setup key from the server operator, username (min. 3 chars), and password (min. 8 chars).");
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.form
      initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25, ease: "easeOut" }}
      className="w-full max-w-[400px] rounded-[28px] border border-neutral-200/80 bg-white px-8 py-9 shadow-xl dark:border-neutral-800 dark:bg-neutral-900"
      onSubmit={(e) => { e.preventDefault(); void submit(); }}
    >
      <LogoMark />
      <h1 className="mt-5 text-center text-[23px] font-medium tracking-tight">Welcome to Caelia</h1>
      <p className="mx-auto mt-1.5 max-w-[300px] text-center text-[13px] leading-relaxed text-neutral-400">
        First time here? Enter the setup key held by your server operator, then create your account.
      </p>
      <div className="mt-6 space-y-2.5">
        <input className={authInputCls} value={key} onChange={(e) => setKey(e.target.value)} placeholder="Setup key (from the backend)" aria-label="Setup key" autoComplete="off" />
        <input className={authInputCls} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Username" aria-label="New username" autoComplete="username" />
        <input className={authInputCls} type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password (min. 8 characters)" aria-label="New password" autoComplete="new-password" />
        <input className={authInputCls} type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="Confirm password" aria-label="Confirm password" autoComplete="new-password" />
        {err ? <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-[13px] text-red-700 dark:bg-red-950/50 dark:text-red-200">{err}</p> : null}
        <button
          type="submit"
          disabled={busy || !key || !username || !password || !confirm}
          className="h-11 w-full cursor-pointer rounded-full bg-neutral-900 text-[14px] font-medium text-white transition hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
        >
          {busy ? "Creating account..." : "Create account and sign in"}
        </button>
        <p className="pt-1 text-center text-[11px] leading-relaxed text-neutral-400">
          Wrong setup keys are rate limited like logins: 5 per minute, 20 per 5 minutes per device.
        </p>
      </div>
    </motion.form>
  );
}

function Login({ onOk }: { onOk: (u: string) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setErr("");
    setBusy(true);
    try {
      const r = await api.login(username, password);
      setToken(r.token);
      onOk(r.username);
    } catch (e: any) {
      setErr(e instanceof ApiError && e.status === 429 ? e.message : "Sign in failed. Check your username and password.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.form
      initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25, ease: "easeOut" }}
      className="w-full max-w-[400px] rounded-[28px] border border-neutral-200/80 bg-white px-8 py-9 shadow-xl dark:border-neutral-800 dark:bg-neutral-900"
      onSubmit={(e) => { e.preventDefault(); void submit(); }}
    >
      <LogoMark />
      <h1 className="mt-5 text-center text-[23px] font-medium tracking-tight">Welcome back</h1>
      <p className="mt-1.5 text-center text-[13px] text-neutral-400">Sign in to your single workspace.</p>
      <div className="mt-6 space-y-2.5">
        <input className={authInputCls} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Username" aria-label="Username" autoComplete="username" />
        <input className={authInputCls} type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" aria-label="Password" autoComplete="current-password" />
        {err ? <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-[13px] text-red-700 dark:bg-red-950/50 dark:text-red-200">{err}</p> : null}
        <button
          type="submit"
          disabled={busy || !username || !password}
          className="h-11 w-full cursor-pointer rounded-full bg-neutral-900 text-[14px] font-medium text-white transition hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
        >
          {busy ? "Signing in..." : "Sign in"}
        </button>
        <div className="flex items-center gap-3 pt-1" aria-hidden>
          <span className="h-px flex-1 bg-neutral-200 dark:bg-neutral-800" />
          <span className="text-[11px] text-neutral-400">single workspace</span>
          <span className="h-px flex-1 bg-neutral-200 dark:bg-neutral-800" />
        </div>
        <p className="text-center text-[11px] leading-relaxed text-neutral-400">
          Login attempts are limited to 5 per minute and 20 per 5 minutes per device.
        </p>
      </div>
    </motion.form>
  );
}

function Canvas({ onChanged }: { onChanged: () => Promise<void> }) {
  const ws = useStore((s) => s.workspace);
  const loading = useStore((s) => s.loading);
  const error = useStore((s) => s.error);
  const setLoading = useStore((s) => s.setLoading);
  const themeMode = useStore((s) => s.theme);
  const resolvedTheme = useStore((s) => s.resolvedTheme);
  const setTheme = useStore((s) => s.setTheme);
  const setSelectedUids = useStore((s) => s.setSelectedUids);
  const dragPos = useStore((s) => s.dragPos);
  const selectedLinkId = useStore((s) => s.selectedLinkId);
  const onlineCount = useStore((s) => s.onlineCount);
  const user = useStore((s) => s.user);
  const setUser = useStore((s) => s.setUser);
  const toast = useStore((s) => s.toast);
  const selectNode = useStore((s) => s.selectNode);
  const selectShape = useStore((s) => s.selectShape);
  const rf = useReactFlow();
  const selectLink = useStore((s) => s.selectLink);
  const setCreateOpen = useStore((s) => s.setCreateOpen);
  const setConfigOpen = useStore((s) => s.setConfigOpen);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; uid: string } | null>(null);
  // True while a node drag or a connection drag is in progress. Server
  // snapshots are never merged into React Flow during a gesture: replacing
  // node objects then drops internal fields (measured/selected) and React
  // Flow fights the parent into React error #185.
  const interacting = useRef(false);
  const rackDrag = useRef<{ id: string; startX: number; startY: number; members: Map<string, { x: number; y: number }> } | null>(null);
  const lastDragSend = useRef(0);

  const derived = useMemo(() => {
    const connected: Record<string, boolean> = {};
    const edgeList: Edge[] = (ws?.links ?? []).map((l) => {
      const src = ws?.nodes.find((n) => n.uid === l.source.node_id);
      const dst = ws?.nodes.find((n) => n.uid === l.target.node_id);
      connected[`${l.source.node_id}:${l.source.port_id}`] = true;
      connected[`${l.target.node_id}:${l.target.port_id}`] = true;
      return {
        id: l.id,
        source: l.source.node_id,
        target: l.target.node_id,
        sourceHandle: l.source.port_id,
        targetHandle: l.target.port_id,
        type: "link",
        style: selectedLinkId ? { opacity: l.id === selectedLinkId ? 1 : 0.3 } : undefined,
        data: {
          link: l,
          srcLabel: src?.ports.find((p) => p.port_id === l.source.port_id)?.ui_label ?? l.source.port_id,
          dstLabel: dst?.ports.find((p) => p.port_id === l.target.port_id)?.ui_label ?? l.target.port_id,
        },
      } as Edge;
    });
    const nodeList: Node[] = [];
    for (const r of ws?.racks ?? []) {
      const rp = dragPos[r.id];
      nodeList.push({ id: r.id, type: "rack", position: rp ?? { x: r.x, y: r.y }, width: r.width, height: r.height, zIndex: -1, style: selectedLinkId ? { opacity: 0.55 } : undefined, data: { rack: r } });
    }
    for (const sh of ws?.shapes ?? []) {
      const size = sh.kind === "text" ? undefined : { width: sh.width ?? 180, height: sh.height ?? (sh.kind === "note" ? 120 : 110) };
      // Layering: rectangle shapes mark areas behind everything; notes and
      // text labels sit at the rack layer (-1), under VM nodes.
      const zIndex = sh.kind === "rect" ? -2 : -1;
      nodeList.push({ id: sh.id, type: "shape", position: { x: sh.x, y: sh.y }, ...(size ?? {}), zIndex, style: selectedLinkId ? { opacity: 0.55 } : undefined, data: { shape: sh } });
    }
    for (const n of ws?.nodes ?? []) {
      const conn: Record<string, boolean> = {};
      for (const p of n.ports ?? []) conn[p.port_id] = !!connected[`${n.uid}:${p.port_id}`];
      const dp = dragPos[n.uid];
      nodeList.push({
        id: n.uid,
        type: n.type === "passive" ? "passive" : "vm",
        position: dp ?? { x: n.position.x, y: n.position.y },
        style: selectedLinkId ? { opacity: 0.55 } : undefined,
        data: { node: n, connected: conn },
      });
    }
    // Signature over ids + positions + serialized payloads. Sync effects below
    // skip work when it is unchanged, and node/edge objects keep their identity
    // between refreshes. Recreating them mid-drag (connection drag included)
    // makes React Flow loop internally (React error #185).
    const sig = JSON.stringify({
      n: nodeList.map((n) => [n.id, n.type, n.position, n.data]),
      e: edgeList.map((e) => [e.id, e.source, e.target, e.sourceHandle, e.targetHandle, e.data]),
    });
    return { nodeList, edgeList, sig };
  }, [ws, dragPos, selectedLinkId]);

  const derivedRef = useRef(derived);
  derivedRef.current = derived;
  const applyDerived = useCallback(() => {
    if (interacting.current) return;
    setNodes((prev) => mergeFlowNodes(prev, derivedRef.current.nodeList));
    setEdges((prev) => mergeFlowEdges(prev, derivedRef.current.edgeList));
  }, [setNodes, setEdges]);
  useEffect(() => { applyDerived(); }, [derived, applyDerived]);

  const createCable = useCallback(
    async (source: { node_id: string; port_id: string }, target: { node_id: string; port_id: string }) => {
      const ws = useStore.getState().workspace;
      const srcNode = ws?.nodes.find((n) => n.uid === source.node_id);
      const dstNode = ws?.nodes.find((n) => n.uid === target.node_id);
      const srcPort = srcNode?.ports.find((x) => x.port_id === source.port_id);
      const dstPort = dstNode?.ports.find((x) => x.port_id === target.port_id);
      if (!srcNode || !dstNode || !srcPort || !dstPort) { toast("Port not found", "error"); return false; }
      if (!portsCompatible(srcPort.kind, dstPort.kind)) {
        toast(`Incompatible ports: ${srcPort.kind} cannot cable to ${dstPort.kind}`, "error");
        return false;
      }
      const cap = linkSpeedCap(srcPort, dstPort);
      const fiber = srcPort.kind.startsWith("sfp") || dstPort.kind.startsWith("sfp") || srcNode.type === "passive" || dstNode.type === "passive";
      const preferred = fiber && cap >= 1000 ? "sfp-1g" : cap > 0 && cap <= 100 ? "cat5-100m" : "cat6-1g";
      const info = mediaInfo(preferred);
      const rate = info ? Math.min(info.rate, cap > 0 ? cap : info.rate) : 1000;
      try {
        await api.createLink({
          source, target,
          media: { profile: preferred, rate_mbps: rate, tx_dbm: 0, rx_dbm: 0, loss_db: 0, rx_sensitivity_dbm: -24, flapping: false },
        });
        toast("Cable connected", "success");
        await onChanged();
        return true;
      } catch (e: any) {
        toast(e.message, "error");
        return false;
      }
    },
    [onChanged, toast],
  );

  const onConnect = useCallback(
    async (c: Connection) => {
      if (!c.source || !c.target || !c.sourceHandle || !c.targetHandle) return;
      if (c.source === c.target) { toast("A node cannot connect to itself", "error"); return; }
      await createCable(
        { node_id: c.source, port_id: c.sourceHandle },
        { node_id: c.target, port_id: c.targetHandle },
      );
    },
    [createCable, toast],
  );

  // Block impossible drags before drop: free ports only, fixed physical
  // families only (an SFP port never mates with plain ethernet, etc.).
  const isValidConnection = useCallback((c: Connection | Edge) => {
    if (!c.source || !c.target || !c.sourceHandle || !c.targetHandle) return false;
    if (c.source === c.target) return false;
    const ws = useStore.getState().workspace;
    if (!ws) return false;
    const srcNode = ws.nodes.find((n) => n.uid === c.source);
    const dstNode = ws.nodes.find((n) => n.uid === c.target);
    const srcPort = srcNode?.ports.find((x) => x.port_id === c.sourceHandle);
    const dstPort = dstNode?.ports.find((x) => x.port_id === c.targetHandle);
    if (!srcNode || !dstNode || !srcPort || !dstPort) return false;
    if (!portsCompatible(srcPort.kind, dstPort.kind)) return false;
    const used = (uid: string, pid: string) =>
      ws.links.some((l) => (l.source.node_id === uid && l.source.port_id === pid) || (l.target.node_id === uid && l.target.port_id === pid));
    return !used(c.source, String(c.sourceHandle)) && !used(c.target, String(c.targetHandle));
  }, []);

  const handleNodeClick = useCallback((_: any, n: Node) => {
    if (n.type === "shape") { selectShape(n.id); return; }
    if (n.type !== "vm" && n.type !== "passive") return;
    const st = useStore.getState();
    const pending = st.pendingCable;
    if (pending && pending.fromUid !== n.id) {
      const ws = st.workspace;
      const srcNode = ws?.nodes.find((x) => x.uid === pending.fromUid);
      const dstNode = ws?.nodes.find((x) => x.uid === n.id);
      const srcPort = srcNode?.ports.find((x) => x.port_id === pending.fromPort);
      const free = dstNode?.ports.find((dp) =>
        srcPort && portsCompatible(srcPort.kind, dp.kind) &&
        !ws?.links.some((l) => (l.source.node_id === n.id && l.source.port_id === dp.port_id) || (l.target.node_id === n.id && l.target.port_id === dp.port_id)));
      if (free) {
        void createCable(
          { node_id: pending.fromUid, port_id: pending.fromPort },
          { node_id: n.id, port_id: free.port_id },
        ).then((ok) => { if (ok) st.setPendingCable(null); });
        selectNode(n.id);
        return;
      }
      toast("No free compatible port on that node for this cable", "error");
      return;
    }
    selectNode(n.id);
  }, [selectNode, selectShape, createCable, toast]);
  const handleEdgeClick = useCallback((_: any, e: Edge) => selectLink(e.id), [selectLink]);
  const handlePaneClick = useCallback(() => {
    selectNode(null); selectLink(null); setSelectedUids([]); setCtxMenu(null);
  }, [selectNode, selectLink, setSelectedUids]);
  const handleSelectionChange = useCallback(({ nodes: sel }: { nodes: Node[] }) => {
    setSelectedUids(sel.map((n) => n.id));
  }, [setSelectedUids]);
  const handleConnectStart = useCallback(() => { interacting.current = true; }, []);
  const handleConnectEnd = useCallback(() => { interacting.current = false; applyDerived(); }, [applyDerived]);
  const handleNodeContextMenu = useCallback((e: React.MouseEvent, n: Node) => {
    e.preventDefault();
    if (n.type === "vm" || n.type === "passive") {
      setCtxMenu({ x: e.clientX, y: e.clientY, uid: n.id });
    }
  }, []);

  const ctxAct = async (fn: () => Promise<unknown>) => {
    setCtxMenu(null);
    try { await fn(); await onChanged(); } catch (e: any) { toast(e.message, "error"); }
  };

  const createShape = async (kind: string) => {
    const center = rf.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    const isNote = kind === "note";
    const created: any = await api.upsertShape({
      kind,
      x: center.x - 90, y: center.y - 55,
      width: 180, height: isNote ? 120 : 110,
      text: kind === "text" ? "Label" : isNote ? "New note" : "",
      color: isNote ? "#fef3c7" : "#111827",
    }).catch((e: any) => { toast(e.message, "error"); return null; });
    if (created?.id) {
      await onChanged();
      selectShape(created.id);
    }
  };

  const [logoutConfirm, setLogoutConfirm] = useState<ConfirmRequest | null>(null);
  const logout = async () => {
    try { await api.logout(); } catch { /* noop */ }
    setToken("");
    setUser(null);
  };

  if (loading && !ws) {
    return (
      <main className="flex h-full items-center justify-center gap-2">
        <Spinner /> <span className="text-sm text-neutral-500">Loading workspace...</span>
      </main>
    );
  }

  const empty = ws !== null && ws.nodes.length === 0 && ws.shapes.length === 0 && !error;

  return (
    <main className="relative h-full w-full" aria-label="Workspace canvas">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        isValidConnection={isValidConnection}
        nodesDraggable
        nodesConnectable
        elementsSelectable
        zoomOnScroll
        panOnDrag
        connectionRadius={10}
        onSelectionChange={handleSelectionChange}
        onNodeClick={handleNodeClick}
        onEdgeClick={handleEdgeClick}
        onPaneClick={handlePaneClick}
        onNodeContextMenu={handleNodeContextMenu}
        onConnectStart={handleConnectStart}
        onConnectEnd={handleConnectEnd}
        onNodeDragStart={(_, n) => {
          interacting.current = true;
          if (n.type === "rack") {
            const wsNow = useStore.getState().workspace;
            const rack = wsNow?.racks.find((r) => r.id === n.id);
            const members = new Map<string, { x: number; y: number }>();
            if (rack) {
              for (const uid of rack.node_ids) {
                const m = wsNow?.nodes.find((x) => x.uid === uid);
                if (m) members.set(uid, { x: m.position.x, y: m.position.y });
              }
            }
            rackDrag.current = { id: n.id, startX: n.position.x, startY: n.position.y, members };
          }
        }}
        onNodeDrag={(_, n) => {
          const now = Date.now();
          const throttled = now - lastDragSend.current < 80;
          if (n.type === "rack" && rackDrag.current) {
            const dx = n.position.x - rackDrag.current.startX;
            const dy = n.position.y - rackDrag.current.startY;
            const starts = rackDrag.current.members;
            setNodes((prev) => prev.map((m) => {
              const s = starts.get(m.id);
              return s ? { ...m, position: { x: s.x + dx, y: s.y + dy } } : m;
            }));
            if (!throttled) {
              lastDragSend.current = now;
              const positions = [...starts.entries()].map(([uid, s]) => ({ uid, x: s.x + dx, y: s.y + dy }));
              positions.push({ uid: n.id, x: n.position.x, y: n.position.y });
              sendDragPositions(positions);
            }
            return;
          }
          if (!throttled && (n.type === "vm" || n.type === "passive")) {
            lastDragSend.current = now;
            const abs = (n as any).positionAbsolute ?? n.position;
            sendDragPositions([{ uid: n.id, x: abs.x, y: abs.y }]);
          }
        }}
        onSelectionDragStart={() => { interacting.current = true; }}
        onNodeDragStop={async (_, n) => {
          interacting.current = false;
          const abs = (n as any).positionAbsolute ?? n.position;
          if (n.type === "shape") {
            const sh = (n.data as any).shape;
            try { await api.upsertShape({ ...sh, x: abs.x, y: abs.y }); } catch { /* resync later */ }
            return;
          }
          try {
            if (n.type === "rack") {
              // Move the whole rack: persist member positions by the same delta.
              const rd = rackDrag.current;
              const wsNow = useStore.getState().workspace;
              const rack = wsNow?.racks.find((r) => r.id === n.id);
              if (rd && rack) {
                const dx = n.position.x - rd.startX;
                const dy = n.position.y - rd.startY;
                for (const [uid, s] of rd.members) {
                  await api.patchNode(uid, { position: { x: s.x + dx, y: s.y + dy, z: 0 } }).catch(() => undefined);
                }
                await api.rackBounds(n.id, { x: n.position.x, y: n.position.y, width: rack.width, height: rack.height }).catch(() => undefined);
              }
              rackDrag.current = null;
            } else if (n.type === "vm" || n.type === "passive") {
              await api.patchNode(n.id, { position: { x: abs.x, y: abs.y, z: 0 } });
              // Grow (never shrink) the rack so a member pushed outside stays inside.
              const wsNow = useStore.getState().workspace;
              const self = wsNow?.nodes.find((x) => x.uid === n.id);
              const rack = self?.rack_id ? wsNow?.racks.find((r) => r.id === self.rack_id) : undefined;
              if (self?.rack_id && rack) {
                const minX = Math.min(rack.x, abs.x - 16);
                const minY = Math.min(rack.y, abs.y - 44);
                const maxX = Math.max(rack.x + rack.width, abs.x + 248);
                const maxY = Math.max(rack.y + rack.height, abs.y + 190);
                await api.rackBounds(rack.id, { x: minX, y: minY, width: maxX - minX, height: maxY - minY });
              }
            }
          } catch { /* next refresh resyncs */ }
          applyDerived();
        }}
        onSelectionDragStop={() => { interacting.current = false; applyDerived(); }}
        fitView
        colorMode={resolvedTheme}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1.4} color={resolvedTheme === "dark" ? "#2e2e33" : "#c9c9c9"} />
        <MiniMap position="bottom-right" pannable zoomable style={{ background: resolvedTheme === "dark" ? "#171717" : "#f7f7f7", borderRadius: 12 }} />
      </ReactFlow>

      {/* Floating top-left actions */}
      <div className="absolute left-3 top-3 z-30 flex flex-col items-start gap-1.5">
        <div className="flex gap-2">
        <motion.div whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }}>
          <Button size="sm" className="rounded-full bg-neutral-900 text-white shadow-lg dark:bg-white dark:text-neutral-900" onPress={() => setCreateOpen(true)}>
            <CirclePlus className="size-4" /> New Node
          </Button>
        </motion.div>
        <motion.div whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }}>
          <Button size="sm" variant="secondary" className="rounded-full bg-white/90 shadow-lg backdrop-blur dark:bg-neutral-800/90" onPress={() => setConfigOpen(true)}>
            <Gear className="size-4" /> Config
          </Button>
        </motion.div>
        </div>
        <div className="flex items-center gap-1.5 rounded-full bg-white/85 px-2.5 py-1 text-[11px] text-neutral-500 shadow backdrop-blur dark:bg-neutral-800/85 dark:text-neutral-300" role="status" aria-label={`${onlineCount} ${onlineCount === 1 ? "device" : "devices"} online`}>
          <span className="size-1.5 rounded-full bg-green-500" aria-hidden />
          {onlineCount} {onlineCount === 1 ? "device" : "devices"} online
        </div>
        <div className="flex gap-1.5" role="toolbar" aria-label="Canvas annotations">
          {([
            ["rect", <FaRegSquare key="i" className="size-4" />, "Add rectangle shape"],
            ["text", <FaFont key="i" className="size-4" />, "Add text label"],
            ["note", <FaNoteSticky key="i" className="size-4" />, "Add sticky note"],
          ] as [string, React.ReactNode, string][]).map(([kind, icon, label]) => (
            <motion.button
              key={kind}
              type="button"
              whileHover={{ scale: 1.06 }} whileTap={{ scale: 0.94 }}
              aria-label={label} title={label}
              className="flex size-9 cursor-pointer items-center justify-center rounded-full bg-white/90 text-neutral-600 shadow backdrop-blur transition hover:bg-white dark:bg-neutral-800/90 dark:text-neutral-300 dark:hover:bg-neutral-800"
              onClick={() => void createShape(kind)}
            >
              {icon}
            </motion.button>
          ))}
        </div>
      </div>

      {/* Floating top-right actions */}
      <div className="absolute right-3 top-3 z-30 flex items-center gap-2">
        <button
          type="button"
          aria-label={`Theme: ${themeMode}. Activate to switch theme.`}
          title={`Theme: ${themeMode} (click to change)`}
          onClick={() => setTheme(themeMode === "system" ? "light" : themeMode === "light" ? "dark" : "system")}
          className="flex size-9 cursor-pointer items-center justify-center rounded-full bg-neutral-900 text-white shadow-lg transition hover:scale-105 dark:bg-white dark:text-neutral-900"
        >
          {themeMode === "dark" ? <MoonIcon /> : themeMode === "light" ? <SunIcon /> : <SystemIcon />}
        </button>
        <Button size="sm" variant="danger" className="rounded-full bg-red-600 text-white shadow-lg" onPress={() => setLogoutConfirm({
          title: "Sign out?",
          message: "This device will be signed out and its realtime connection closed. Other signed-in devices stay connected.",
          confirmLabel: "Sign out",
          run: async () => { await logout(); },
        })}>
          <ArrowRightFromLine className="size-4" /> Logout
        </Button>
      </div>

      {ws?.host?.networking_mode === "socket" ? (
        <div role="status" className="absolute bottom-10 left-3 z-30 max-w-[440px] rounded-2xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[12px] leading-relaxed text-amber-900 shadow-lg dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-100">
          <b>Fallback networking active.</b> This host has no usable tap device (/dev/net/tun), so QEMU socket/multicast networking is used instead.
          It works, but performance may be lower, and tc impairment, passive-media emulation, the WireGuard bridge, and NAT uplink are unavailable.
          For full speed, run the server where /dev/net/tun and NET_ADMIN are available.
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="absolute left-1/2 top-16 z-30 flex -translate-x-1/2 items-center gap-3 rounded-full bg-red-600 px-4 py-2 text-[13px] text-white shadow-xl">
          <span>Failed to load workspace: {error}</span>
          <button type="button" className="cursor-pointer rounded-full bg-white/20 px-2.5 py-1 font-medium" onClick={() => { setLoading(true); void onChanged(); }}>Retry</button>
        </div>
      ) : null}

      {empty ? (
        <div className="absolute inset-0 z-10 flex items-center justify-center">
          <motion.button
            type="button"
            aria-label="Get started with new node"
            onClick={() => setCreateOpen(true)}
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            whileHover={{ scale: 1.04 }}
            whileTap={{ scale: 0.97 }}
            transition={{ duration: 0.22 }}
            className="flex cursor-pointer flex-col items-center gap-3"
          >
            <span className="flex size-[88px] items-center justify-center rounded-[4px] border-[3px] border-dashed border-neutral-400 text-[44px] font-light leading-none text-neutral-500 dark:border-neutral-500 dark:text-neutral-400" aria-hidden>
              +
            </span>
            <span className="text-[14px] text-neutral-500 dark:text-neutral-400">Get started with new node</span>
          </motion.button>
        </div>
      ) : null}

      <div className="pointer-events-none absolute bottom-3 left-3 z-10 text-[11px] text-neutral-400 dark:text-neutral-500">
        {ws?.workspace_name ?? "workspace"} · {ws?.nodes.length ?? 0} nodes · {user ?? ""}
      </div>

      {ctxMenu ? (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setCtxMenu(null)} onContextMenu={(e) => { e.preventDefault(); setCtxMenu(null); }} />
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.12 }}
            className="fixed z-50 min-w-[210px] rounded-2xl border border-neutral-200/80 bg-white p-1.5 shadow-2xl dark:border-neutral-800 dark:bg-neutral-900"
            style={{ left: Math.min(ctxMenu.x, window.innerWidth - 230), top: Math.min(ctxMenu.y, window.innerHeight - 300) }}
            role="menu" aria-label="Node actions"
          >
            {(() => {
              const n = ws?.nodes.find((x) => x.uid === ctxMenu.uid);
              if (!n) return null;
              const isVM = n.type !== "passive" && !(n.type === "switch" && n.subtype === "unmanaged");
              const running = n.observed_state === "running";
              const paused = n.observed_state === "paused";
              const item = "flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-left text-[13px] hover:bg-neutral-100 dark:hover:bg-neutral-800";
              return (
                <>
                  <p className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">{n.name}</p>
                  {isVM ? <button type="button" role="menuitem" className={item} onClick={() => { setCtxMenu(null); useStore.getState().setConsoleUid(n.uid); }}>Open Console Machine</button> : null}
                  <button type="button" role="menuitem" className={item} onClick={() => { setCtxMenu(null); selectNode(n.uid); }}>More info</button>
                  {n.type === "passive" ? (
                    <button type="button" role="menuitem" className={item} onClick={() => void ctxAct(() => api.patchNode(n.uid, { power: n.power === "off" ? "on" : "off" }))}>{n.power === "off" ? "Power on" : "Power off"}</button>
                  ) : running || paused ? (
                    <button type="button" role="menuitem" className={item} onClick={() => void ctxAct(() => api.power(n.uid, "shutdown"))}>Stop</button>
                  ) : (
                    <button type="button" role="menuitem" className={item} onClick={() => void ctxAct(() => api.power(n.uid, "start"))}>Start</button>
                  )}
                  {isVM && running ? <button type="button" role="menuitem" className={item} onClick={() => void ctxAct(() => api.power(n.uid, "pause"))}>Pause</button> : null}
                  {isVM && paused ? <button type="button" role="menuitem" className={item} onClick={() => void ctxAct(() => api.power(n.uid, "resume"))}>Resume</button> : null}
                  <button type="button" role="menuitem" className={`${item} text-red-600`} onClick={() => void ctxAct(() => api.deleteNode(n.uid))}>Delete machine</button>
                </>
              );
            })()}
          </motion.div>
        </>
      ) : null}
      <ConfirmModal request={logoutConfirm} onClose={() => setLogoutConfirm(null)} />
    </main>
  );
}


function Tour() {
  const step = useStore((s) => s.tourStep);
  const setTourStep = useStore((s) => s.setTourStep);
  if (step < 0) return null;
  const done = () => { localStorage.setItem("caelia_tour_seen", "1"); setTourStep(-1); };
  return (
    <AnimatePresence>
      <motion.div
        key={step}
        initial={{ y: 16, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 8, opacity: 0 }} transition={{ duration: 0.2 }}
        className="absolute bottom-10 left-3 z-30 w-[330px] max-w-[90vw] rounded-2xl border border-neutral-200/70 bg-white p-4 shadow-xl dark:border-neutral-800 dark:bg-neutral-900"
        role="dialog" aria-label="Getting started tour"
      >
        <p className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Tour {step + 1}/{TOUR_STEPS.length}</p>
        <p className="mt-1 text-[13px] leading-relaxed">{TOUR_STEPS[step]}</p>
        <div className="mt-3 flex gap-2">
          {step < TOUR_STEPS.length - 1 ? (
            <Button size="sm" className="rounded-full" onPress={() => setTourStep(step + 1)}>Next</Button>
          ) : (
            <Button size="sm" className="rounded-full" onPress={done}>Done</Button>
          )}
          <Button size="sm" variant="tertiary" className="rounded-full" onPress={done}>Skip tour</Button>
        </div>
      </motion.div>
    </AnimatePresence>
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  const dismiss = useStore((s) => s.dismissToast);
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[340px] max-w-[92vw] flex-col gap-2" aria-live="polite">
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.button
            key={t.id}
            type="button"
            initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 24 }}
            onClick={() => dismiss(t.id)}
            className={`pointer-events-auto cursor-pointer rounded-2xl px-3.5 py-2.5 text-left text-[13px] shadow-xl ${
              t.kind === "error" ? "bg-red-600 text-white" : t.kind === "success" ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900" : "bg-white text-neutral-800 dark:bg-neutral-800 dark:text-neutral-100"
            }`}
          >
            {t.text}
          </motion.button>
        ))}
      </AnimatePresence>
    </div>
  );
}
