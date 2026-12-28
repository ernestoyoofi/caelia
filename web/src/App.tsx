import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  MiniMap,
  useNodesState,
  useEdgesState,
  type Node,
  type Edge,
  type Connection,
} from "@xyflow/react";
import { AnimatePresence, motion } from "framer-motion";
import { Button, Spinner } from "@heroui/react";
import CirclePlus from "@gravity-ui/icons/CirclePlus";
import Gear from "@gravity-ui/icons/Gear";
import ArrowRightFromLine from "@gravity-ui/icons/ArrowRightFromLine";
import { api, eventsWsUrl, getToken, setToken, ApiError } from "./api";
import { useStore } from "./store";
import { VMNode, PassiveNode, RackNode, ShapeNode, LinkEdge } from "./components/NodeCard";
import { Inspector } from "./components/Inspector";
import { CreateNodeModal, ConfigSheet, TerminalModal } from "./components/Modals";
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
  const theme = useStore((s) => s.theme);
  const [setupNeeded, setSetupNeeded] = useState<boolean | null>(null);

  const refresh = useCallback(async () => {
    try {
      const ws = (await api.workspace()) as Workspace;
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
    const connect = () => {
      const sock = new WebSocket(eventsWsUrl());
      sock.onmessage = (e) => {
        try {
          const msg = JSON.parse(String(e.data));
          if (msg.type === "snapshot") {
            // Merge defensively: keep profiles/host from REST if a snapshot lacks them.
            const prev = useStore.getState().workspace;
            setWorkspace({
              ...msg.workspace,
              profiles: msg.workspace.profiles ?? prev?.profiles ?? [],
              host: msg.workspace.host ?? prev?.host,
            });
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
            const interesting = ["node_crashed", "node_error", "export_done", "export_failed", "import_done", "link_state"];
            if (interesting.includes(ev.kind)) {
              toast(ev.message, ev.kind.includes("crash") || ev.kind.includes("error") || ev.kind.includes("failed") ? "error" : "info");
            }
            void refresh();
          } else if (msg.type === "link") {
            void refresh();
          }
        } catch { /* ignore malformed messages */ }
      };
      sock.onclose = () => { if (!closed) retry = setTimeout(connect, 2000); };
      sock.onerror = () => { try { sock.close(); } catch { /* noop */ } };
    };
    connect();
    return () => { closed = true; clearTimeout(retry); };
  }, [user, refresh, setWorkspace, toast]);

  const wrapClass = theme === "dark" ? "dark " : "";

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
    <div className={`${wrapClass}h-full text-neutral-900 dark:text-neutral-100`} style={{ background: theme === "dark" ? "#0a0a0b" : "#eeeeee" }}>
      <Canvas onChanged={refresh} />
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
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const user = useStore((s) => s.user);
  const setUser = useStore((s) => s.setUser);
  const toast = useStore((s) => s.toast);
  const selectNode = useStore((s) => s.selectNode);
  const selectLink = useStore((s) => s.selectLink);
  const setCreateOpen = useStore((s) => s.setCreateOpen);
  const setConfigOpen = useStore((s) => s.setConfigOpen);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [rfSelected, setRfSelected] = useState<string[]>([]);
  const dragging = useRef(false);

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
        data: {
          link: l,
          srcLabel: src?.ports.find((p) => p.port_id === l.source.port_id)?.ui_label ?? l.source.port_id,
          dstLabel: dst?.ports.find((p) => p.port_id === l.target.port_id)?.ui_label ?? l.target.port_id,
        },
      } as Edge;
    });
    const nodeList: Node[] = [];
    for (const r of ws?.racks ?? []) {
      nodeList.push({ id: r.id, type: "rack", position: { x: r.x, y: r.y }, width: r.width, height: r.height, draggable: false, zIndex: -1, data: { rack: r } });
    }
    for (const sh of ws?.shapes ?? []) {
      nodeList.push({ id: sh.id, type: "shape", position: { x: sh.x, y: sh.y }, data: { shape: sh } });
    }
    for (const n of ws?.nodes ?? []) {
      const conn: Record<string, boolean> = {};
      for (const p of n.ports) conn[p.port_id] = !!connected[`${n.uid}:${p.port_id}`];
      nodeList.push({
        id: n.uid,
        type: n.type === "passive" ? "passive" : "vm",
        position: { x: n.position.x, y: n.position.y },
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
  }, [ws]);

  const lastSig = useRef("");
  useEffect(() => {
    if (derived.sig === lastSig.current) return;
    lastSig.current = derived.sig;
    if (!dragging.current) {
      setNodes((prev) => {
        const prevById = new Map(prev.map((n) => [n.id, n]));
        return derived.nodeList.map((n) => {
          const old = prevById.get(n.id);
          if (!old) return n;
          // Reuse the previous object (and its live position) when only
          // unrelated fields changed; React Flow keeps working on it.
          const sameData = JSON.stringify(old.data) === JSON.stringify(n.data);
          return sameData ? { ...old, position: old.position } : { ...n, position: old.position };
        });
      });
    }
    setEdges(derived.edgeList);
  }, [derived, setNodes, setEdges]);

  const onConnect = useCallback(
    async (c: Connection) => {
      if (!c.source || !c.target || !c.sourceHandle || !c.targetHandle) return;
      if (c.source === c.target) { toast("A node cannot connect to itself", "error"); return; }
      try {
        await api.createLink({
          source: { node_id: c.source, port_id: c.sourceHandle },
          target: { node_id: c.target, port_id: c.targetHandle },
          media: { profile: "cat6-1g", rate_mbps: 1000, tx_dbm: 0, rx_dbm: 0, loss_db: 0, rx_sensitivity_dbm: -24, flapping: false },
        });
        toast("Cable connected", "success");
        await onChanged();
      } catch (e: any) {
        toast(e.message, "error");
      }
    },
    [onChanged, toast],
  );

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
        nodesDraggable
        nodesConnectable
        elementsSelectable
        zoomOnScroll
        panOnDrag
        onSelectionChange={({ nodes: sel }) => setRfSelected(sel.map((n) => n.id))}
        onNodeClick={(_, n) => { if (n.type === "vm" || n.type === "passive") selectNode(n.id); }}
        onEdgeClick={(_, e) => selectLink(e.id)}
        onPaneClick={() => { selectNode(null); selectLink(null); setRfSelected([]); }}
        onNodeDragStart={() => { dragging.current = true; }}
        onNodeDragStop={async (_, n) => {
          dragging.current = false;
          const abs = (n as any).positionAbsolute ?? n.position;
          if (n.type === "vm" || n.type === "passive") {
            try { await api.patchNode(n.id, { position: { x: abs.x, y: abs.y, z: 0 } }); }
            catch { /* next refresh resyncs */ }
          }
        }}
        fitView
        colorMode={theme}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1.4} color={theme === "dark" ? "#2e2e33" : "#c9c9c9"} />
        <MiniMap position="bottom-right" pannable zoomable style={{ background: theme === "dark" ? "#171717" : "#f7f7f7", borderRadius: 12 }} />
      </ReactFlow>

      {/* Floating top-left actions */}
      <div className="absolute left-3 top-3 z-30 flex gap-2">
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

      {/* Floating top-right actions */}
      <div className="absolute right-3 top-3 z-30 flex items-center gap-2">
        <button
          type="button"
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          title={theme === "dark" ? "Light theme" : "Dark theme"}
          onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          className="flex size-9 cursor-pointer items-center justify-center rounded-full bg-neutral-900 shadow-lg transition hover:scale-105 dark:bg-white"
        >
          <span className="block size-4 rounded-full border-2 border-white dark:border-neutral-900" style={{ background: theme === "dark" ? "#0a0a0b" : "linear-gradient(90deg, #fff 50%, #111 50%)", borderColor: theme === "dark" ? "#0a0a0b" : "#fff" }} aria-hidden />
        </button>
        <Button size="sm" variant="danger" className="rounded-full bg-red-600 text-white shadow-lg" onPress={() => void logout()}>
          <ArrowRightFromLine className="size-4" /> Logout
        </Button>
      </div>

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

      <SelectionBarInner selected={rfSelected} onChanged={onChanged} />
    </main>
  );
}

function SelectionBarInner({ selected, onChanged }: { selected: string[]; onChanged: () => Promise<void> }) {
  const toast = useStore((s) => s.toast);
  const ws = useStore((s) => s.workspace);
  const [rackName, setRackName] = useState("");
  const nodeUids = selected.filter((id) => ws?.nodes.some((n) => n.uid === id));
  if (nodeUids.length === 0) return null;
  const rackId = ws?.nodes.find((n) => n.uid === nodeUids[0])?.rack_id;

  const batch = async (action: string) => {
    try {
      await api.batchPower(nodeUids, action);
      toast(`Batch ${action} applied to ${nodeUids.length} nodes`, "success");
      await onChanged();
    } catch (e: any) { toast(e.message, "error"); }
  };

  return (
    <motion.div
      initial={{ y: -14, opacity: 0 }} animate={{ y: 0, opacity: 1 }}
      className="absolute left-1/2 top-14 z-30 flex -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-full border border-neutral-200/70 bg-white px-3 py-2 shadow-xl dark:border-neutral-800 dark:bg-neutral-900"
      role="toolbar" aria-label="Selection actions"
    >
      <span className="text-[13px] font-semibold">As selection ({nodeUids.length})</span>
      <input
        aria-label="Rack name"
        className="w-32 rounded-full border border-neutral-200 px-2.5 py-1 text-[12px] dark:border-neutral-700 dark:bg-neutral-800"
        placeholder="Rack name"
        value={rackName}
        onChange={(e) => setRackName(e.target.value)}
      />
      <Button size="sm" variant="secondary" className="rounded-full" onPress={async () => {
        try {
          await api.groupRack({ name: rackName || "Rack", node_uids: nodeUids });
          toast("Rack created", "success");
          await onChanged();
        } catch (e: any) { toast(e.message, "error"); }
      }}>Group to rack</Button>
      {rackId ? (
        <Button size="sm" variant="secondary" className="rounded-full" onPress={async () => { await api.ungroupRack(rackId); toast("Rack released", "success"); await onChanged(); }}>Ungroup</Button>
      ) : null}
      <Button size="sm" className="rounded-full" onPress={() => void batch("start")}>Turn on all</Button>
      <Button size="sm" variant="secondary" className="rounded-full" onPress={() => void batch("shutdown")}>Shutdown all</Button>
      <Button size="sm" variant="tertiary" className="rounded-full text-red-600" onPress={() => void batch("force_off")}>Turn off all (force)</Button>
    </motion.div>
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
