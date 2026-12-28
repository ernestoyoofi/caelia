import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  applyNodeChanges,
  type Node,
  type Edge,
  type Connection,
  type NodeChange,
} from "@xyflow/react";
import { Button, Chip, Input, Label, Spinner, TextField } from "@heroui/react";
import CirclePlus from "@gravity-ui/icons/CirclePlus";
import FolderOpen from "@gravity-ui/icons/FolderOpen";
import ArrowRightFromLine from "@gravity-ui/icons/ArrowRightFromLine";
import { api, eventsWsUrl, getToken, setToken, ApiError } from "./api";
import { useStore, nodeByUid } from "./store";
import { VMNode, PassiveNode, RackNode, ShapeNode, LinkEdge } from "./components/NodeCard";
import { Inspector } from "./components/Inspector";
import { CreateNodeModal, ArchivesModal, TerminalModal } from "./components/Modals";
import type { Workspace } from "./types";

const nodeTypes = { vm: VMNode, passive: PassiveNode, rack: RackNode, shape: ShapeNode };
const edgeTypes = { link: LinkEdge };

const TOUR_STEPS = [
  "Selamat datang di Caelia. Tombol New node membuat node baru. Ada tiga kelompok utama: router, switch, dan compute (machine).",
  "Buat 2 node compute (Alpine). Opsional, isi Machine Wizard untuk username, password, DNS, dan IP statis.",
  "Klik node pertama, buka tab Cabling, lalu klik New cable network pada port ethernet 1.",
  "Klik node kedua, pilih port tujuan (eth0 atau eth1) dengan Connect here. Kabel PtP langsung terbentuk seperti kabel fisik.",
  "Klik salah satu node, tekan Open Console Node untuk membuka terminal serial QEMU.",
  "Di console Alpine, set IP statis bila belum dari wizard, misalnya ip addr add 192.168.1.1/24 dev eth0 lalu ip link set eth0 up.",
  "Ping dua arah antara kedua node. Koneksi berhasil bila keduanya membalas.",
];

export default function App() {
  const user = useStore((s) => s.user);
  const setUser = useStore((s) => s.setUser);
  const workspace = useStore((s) => s.workspace);
  const loading = useStore((s) => s.loading);
  const error = useStore((s) => s.error);
  const setWorkspace = useStore((s) => s.setWorkspace);
  const setLoading = useStore((s) => s.setLoading);
  const setError = useStore((s) => s.setError);
  const toast = useStore((s) => s.toast);
  const selectNode = useStore((s) => s.selectNode);
  const selectLink = useStore((s) => s.selectLink);

  const refresh = useCallback(async () => {
    try {
      const ws = (await api.workspace()) as Workspace;
      setWorkspace(ws);
    } catch (e: any) {
      setError(e.message ?? String(e));
    }
  }, [setWorkspace, setError]);

  const [setupNeeded, setSetupNeeded] = useState<boolean | null>(null);

  // session check (first-run setup takes precedence over login)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const st = await api.setupStatus();
        if (cancelled) return;
        setSetupNeeded(st.needed);
        if (st.needed) { setLoading(false); return; }
      } catch { /* status check gagal, lanjut ke sesi normal */ }
      try {
        const me = await api.me();
        if (!cancelled) { setUser(me.username); }
      } catch {
        if (!cancelled) { setUser(null); setLoading(false); }
      }
    })();
    return () => { cancelled = true; };
  }, [setUser, setLoading]);

  // initial load + empty-workspace tour
  useEffect(() => {
    if (!user) return;
    void refresh();
  }, [user, refresh]);

  useEffect(() => {
    if (workspace && workspace.nodes.length === 0 && workspace.shapes.length === 0) {
      if (localStorage.getItem("caelia_tour_seen") !== "1" && useStore.getState().tourStep < 0) {
        useStore.getState().setTourStep(0);
      }
    }
  }, [workspace]);

  // realtime events
  const wsRef = useRef<WebSocket | null>(null);
  useEffect(() => {
    if (!user) return;
    let closed = false;
    let retry: ReturnType<typeof setTimeout>;
    const connect = () => {
      const sock = new WebSocket(eventsWsUrl());
      wsRef.current = sock;
      sock.onmessage = (e) => {
        try {
          const msg = JSON.parse(String(e.data));
          if (msg.type === "snapshot") {
            setWorkspace(msg.workspace);
          } else if (msg.type === "telemetry") {
            useStore.getState().setTelemetry(msg.uid, msg.telemetry);
          } else if (msg.type === "event") {
            const ev = msg.event;
            const interesting = ["node_crashed", "node_error", "export_done", "export_failed", "import_done", "link_state"];
            if (interesting.includes(ev.kind)) toast(ev.message, ev.kind.includes("crash") || ev.kind.includes("error") || ev.kind.includes("failed") ? "error" : "info");
            void refresh();
          } else if (msg.type === "link") {
            void refresh();
          }
        } catch { /* ignore malformed */ }
      };
      sock.onclose = () => {
        if (!closed) retry = setTimeout(connect, 2000);
      };
      sock.onerror = () => { try { sock.close(); } catch { /* noop */ } };
    };
    connect();
    return () => { closed = true; clearTimeout(retry); wsRef.current?.close(); };
  }, [user, refresh, setWorkspace, toast]);

  if (setupNeeded) {
    return <Setup onOk={(u) => { setSetupNeeded(false); setUser(u); }} />;
  }

  if (!user) {
    if (loading && getToken()) {
      return (
        <main className="flex h-full items-center justify-center">
          <Spinner /> <span className="ml-3 text-sm text-neutral-500">Memuat sesi...</span>
        </main>
      );
    }
    return <Login onOk={(u) => setUser(u)} />;
  }

  return (
    <div className="flex h-full flex-col">
      <Toolbar onLogout={async () => { try { await api.logout(); } catch { /* noop */ } setToken(""); setUser(null); }} />
      {error ? (
        <div role="alert" className="mx-3 mt-2 flex items-center justify-between rounded-xl bg-red-50 px-4 py-2 text-[13px] text-red-800">
          <span>Gagal memuat workspace: {error}</span>
          <Button size="sm" variant="secondary" onPress={() => { setLoading(true); void refresh(); }}>Coba lagi</Button>
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1">
        {loading ? (
          <div className="flex h-full flex-col items-center justify-center gap-2">
            <Spinner />
            <p className="text-sm text-neutral-500">Memuat workspace...</p>
          </div>
        ) : (
          <Canvas onChanged={refresh} />
        )}
        <Inspector onChanged={refresh} />
        <SelectionBar onChanged={refresh} />
        <Tour />
        <Toasts />
      </div>
      <CreateNodeModal onChanged={refresh} />
      <ArchivesModal onChanged={refresh} />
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
    if (password !== confirm) { setErr("Konfirmasi password tidak sama."); return; }
    if (password.length < 8) { setErr("Password minimal 8 karakter."); return; }
    setBusy(true);
    try {
      const r = await api.setup(key, username, password);
      setToken(r.token);
      onOk(r.username);
    } catch (e: any) {
      setErr(e instanceof ApiError && e.status === 429 ? e.message : "Setup gagal. Periksa setup key, username (min. 3 karakter), dan password (min. 8 karakter).");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex h-full items-center justify-center px-4">
      <form
        className="w-full max-w-[380px] rounded-2xl bg-white p-6 shadow-xl"
        onSubmit={(e) => { e.preventDefault(); void submit(); }}
      >
        <h1 className="text-xl font-bold">Setup Pertama Caelia</h1>
        <p className="mb-4 mt-1 text-[13px] leading-relaxed text-neutral-500">
          Belum ada akun di server ini. Masukkan <b>setup key</b> dari operator server
          (variabel <span className="mono">CAELIA_SETUP_KEY</span> di backend, atau yang tercetak
          sekali di log server), lalu tentukan username dan password kamu.
          Setelah setup selesai, halaman ini tidak akan muncul lagi.
        </p>
        <div className="space-y-3">
          <TextField aria-label="Setup key">
            <Label>Setup key (dari backend)</Label>
            <Input value={key} onChange={(e) => setKey((e.target as HTMLInputElement).value)} autoComplete="off" />
          </TextField>
          <TextField aria-label="Username baru">
            <Label>Username baru</Label>
            <Input value={username} onChange={(e) => setUsername((e.target as HTMLInputElement).value)} autoComplete="username" />
          </TextField>
          <TextField aria-label="Password baru">
            <Label>Password baru (min. 8 karakter)</Label>
            <Input type="password" value={password} onChange={(e) => setPassword((e.target as HTMLInputElement).value)} autoComplete="new-password" />
          </TextField>
          <TextField aria-label="Konfirmasi password">
            <Label>Konfirmasi password</Label>
            <Input type="password" value={confirm} onChange={(e) => setConfirm((e.target as HTMLInputElement).value)} autoComplete="new-password" />
          </TextField>
          {err ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-700">{err}</p> : null}
          <Button className="w-full" type="submit" isDisabled={busy || !key || !username || !password || !confirm}>
            {busy ? "Menyimpan..." : "Selesaikan setup"}
          </Button>
          <p className="text-[11px] leading-relaxed text-neutral-400">
            Percobaan setup key yang salah dibatasi seperti login: 5 kali per menit, 20 kali per 5 menit per perangkat.
          </p>
        </div>
      </form>
    </main>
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
      setErr(e instanceof ApiError && e.status === 429 ? e.message : "Login gagal. Periksa username dan password.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex h-full items-center justify-center px-4">
      <form
        className="w-full max-w-[360px] rounded-2xl bg-white p-6 shadow-xl"
        onSubmit={(e) => { e.preventDefault(); void submit(); }}
      >
        <h1 className="text-xl font-bold">Caelia</h1>
        <p className="mb-4 mt-1 text-[13px] text-neutral-500">
          Simulator topologi jaringan berbasis QEMU/KVM. Satu workspace, langsung kerja.
        </p>
        <div className="space-y-3">
          <TextField aria-label="Username">
            <Label>Username</Label>
            <Input value={username} onChange={(e) => setUsername((e.target as HTMLInputElement).value)} autoComplete="username" />
          </TextField>
          <TextField aria-label="Password">
            <Label>Password</Label>
            <Input type="password" value={password} onChange={(e) => setPassword((e.target as HTMLInputElement).value)} autoComplete="current-password" />
          </TextField>
          {err ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-700">{err}</p> : null}
          <Button className="w-full" type="submit" isDisabled={busy || !username || !password}>
            {busy ? "Masuk..." : "Login"}
          </Button>
          <p className="text-[11px] text-neutral-400">Batas percobaan login: 5 kali per menit, 20 kali per 5 menit per perangkat.</p>
        </div>
      </form>
    </main>
  );
}

function Toolbar({ onLogout }: { onLogout: () => Promise<void> }) {
  const ws = useStore((s) => s.workspace);
  const user = useStore((s) => s.user);
  const setCreateOpen = useStore((s) => s.setCreateOpen);
  const setArchivesOpen = useStore((s) => s.setArchivesOpen);
  const setTourStep = useStore((s) => s.setTourStep);
  const toast = useStore((s) => s.toast);
  const host = ws?.host;
  return (
    <header className="z-20 flex items-center gap-2 border-b border-neutral-200/70 bg-white/80 px-3 py-2 backdrop-blur">
      <span className="text-[15px] font-bold">Caelia</span>
      <Chip size="sm" variant="soft">{ws?.workspace_name ?? "..."}</Chip>
      {host ? (
        <span className="hidden text-[11px] text-neutral-400 md:inline">
          {host.cpu_count} CPU host · KVM {host.kvm ? "tersedia" : "tidak terdeteksi"} · TUN {host.networking ? "tersedia" : "tidak terdeteksi"}
        </span>
      ) : null}
      <div className="flex-1" />
      <Button size="sm" onPress={() => setCreateOpen(true)}>
        <CirclePlus className="size-4" /> New node
      </Button>
      <Button size="sm" variant="secondary" onPress={() => setArchivesOpen(true)}>
        <FolderOpen className="size-4" /> Backup / Arsip
      </Button>
      <Button size="sm" variant="tertiary" onPress={() => setTourStep(0)}>Tour</Button>
      <span className="hidden text-[12px] text-neutral-500 sm:inline">{user}</span>
      <Button size="sm" variant="tertiary" onPress={() => void onLogout()}>
        <ArrowRightFromLine className="size-4" /> Logout
      </Button>
    </header>
  );
}

function Canvas({ onChanged }: { onChanged: () => Promise<void> }) {
  const ws = useStore((s) => s.workspace);
  const toast = useStore((s) => s.toast);
  const selectNode = useStore((s) => s.selectNode);
  const selectLink = useStore((s) => s.selectLink);
  const [rfNodes, setRfNodes] = useState<Node[]>([]);
  const [rfSelected, setRfSelected] = useState<string[]>([]);

  const { nodes, edges, connectedMap } = useMemo(() => {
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
      nodeList.push({
        id: r.id, type: "rack", position: { x: r.x, y: r.y },
        width: r.width, height: r.height, draggable: false, selectable: true,
        zIndex: -1, data: { rack: r },
      });
    }
    for (const sh of ws?.shapes ?? []) {
      nodeList.push({
        id: sh.id, type: "shape", position: { x: sh.x, y: sh.y },
        data: { shape: sh },
      });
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
    return { nodes: nodeList, edges: edgeList, connectedMap: connected };
  }, [ws]);

  // keep local nodes in sync when workspace changes and user is not dragging
  const dragging = useRef(false);
  useEffect(() => {
    if (!dragging.current) setRfNodes(nodes);
  }, [nodes]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    setRfNodes((nds) => applyNodeChanges(changes, nds));
  }, []);

  const onConnect = useCallback(
    async (c: Connection) => {
      if (!c.source || !c.target || !c.sourceHandle || !c.targetHandle) return;
      try {
        await api.createLink({
          source: { node_id: c.source, port_id: c.sourceHandle },
          target: { node_id: c.target, port_id: c.targetHandle },
          media: { profile: "cat6-1g", rate_mbps: 1000, tx_dbm: 0, rx_dbm: 0, loss_db: 0, rx_sensitivity_dbm: -24, flapping: false },
        });
        toast("Kabel terhubung", "success");
        await onChanged();
      } catch (e: any) {
        toast(e.message, "error");
      }
    },
    [onChanged, toast],
  );

  if (!ws) return null;

  const empty = ws.nodes.length === 0 && ws.shapes.length === 0;

  return (
    <div className="relative h-full w-full" style={{ minHeight: 320 }}>
      <ReactFlow
        nodes={rfNodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onConnect={onConnect}
        onSelectionChange={({ nodes: sel }) => setRfSelected(sel.map((n) => n.id))}
        onNodeClick={(_, n) => { if (n.type === "vm" || n.type === "passive") selectNode(n.id); }}
        onNodeDoubleClick={() => { /* fokus saja, detail dibuka dari klik tunggal */ }}
        onEdgeClick={(_, e) => selectLink(e.id)}
        onPaneClick={() => { selectNode(null); selectLink(null); }}
        onNodeDragStart={() => { dragging.current = true; }}
        onNodeDragStop={async (_, n) => {
          dragging.current = false;
          const abs = (n as any).positionAbsolute ?? n.position;
          try {
            await api.patchNode(n.id, { position: { x: abs.x, y: abs.y, z: 0 } });
          } catch { /* posisi akan disinkronkan ulang saat refresh */ }
        }}
        fitView
        colorMode="light"
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1.4} color="#c9c9c9" />
        <Controls position="bottom-left" />
        <MiniMap position="bottom-right" pannable zoomable style={{ background: "#f7f7f7" }} />
      </ReactFlow>
      {empty ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="rounded-2xl bg-white/85 px-6 py-5 text-center shadow-lg">
            <p className="text-[15px] font-semibold">Workspace kosong</p>
            <p className="mt-1 text-[13px] text-neutral-500">
              Klik <b>New node</b> untuk membuat node pertama, atau ikuti Tour singkat di kiri bawah.
            </p>
          </div>
        </div>
      ) : null}
      <SelectionBarInner selected={rfSelected} onChanged={onChanged} />
    </div>
  );
}

function SelectionBar({ onChanged }: { onChanged: () => Promise<void> }) {
  // handled inside Canvas (needs RF selection); this wrapper stays empty
  void onChanged;
  return null;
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
      toast(`Batch ${action} selesai untuk ${nodeUids.length} node`, "success");
      await onChanged();
    } catch (e: any) { toast(e.message, "error"); }
  };

  return (
    <div className="absolute left-1/2 top-3 z-20 flex -translate-x-1/2 flex-wrap items-center gap-2 rounded-2xl bg-white px-3 py-2 shadow-xl" role="toolbar" aria-label="Aksi seleksi">
      <span className="text-[13px] font-semibold">As selection ({nodeUids.length})</span>
      <input
        aria-label="Nama rack"
        className="w-36 rounded-lg border border-neutral-200 px-2 py-1 text-[12px]"
        placeholder="Nama rack"
        value={rackName}
        onChange={(e) => setRackName(e.target.value)}
      />
      <Button size="sm" variant="secondary" onPress={async () => {
        try {
          await api.groupRack({ name: rackName || "Rack", node_uids: nodeUids });
          toast("Rack dibuat", "success");
          await onChanged();
        } catch (e: any) { toast(e.message, "error"); }
      }}>Group to rack</Button>
      {rackId ? (
        <Button size="sm" variant="secondary" onPress={async () => { await api.ungroupRack(rackId); toast("Rack dilepas", "success"); await onChanged(); }}>Ungroup</Button>
      ) : null}
      <Button size="sm" onPress={() => void batch("start")}>Turn on all</Button>
      <Button size="sm" variant="secondary" onPress={() => void batch("shutdown")}>Shutdown all</Button>
      <Button size="sm" variant="tertiary" className="text-red-600" onPress={() => void batch("force_off")}>Turn off all (force)</Button>
    </div>
  );
}

function Tour() {
  const step = useStore((s) => s.tourStep);
  const setTourStep = useStore((s) => s.setTourStep);
  if (step < 0) return null;
  const done = () => { localStorage.setItem("caelia_tour_seen", "1"); setTourStep(-1); };
  return (
    <div className="absolute bottom-14 left-3 z-30 w-[330px] max-w-[90vw] rounded-2xl bg-white p-4 shadow-xl" role="dialog" aria-label="Panduan awal">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Tour {step + 1}/{TOUR_STEPS.length}</p>
      <p className="mt-1 text-[13px] leading-relaxed">{TOUR_STEPS[step]}</p>
      <div className="mt-3 flex gap-2">
        {step < TOUR_STEPS.length - 1 ? (
          <Button size="sm" onPress={() => setTourStep(step + 1)}>Lanjut</Button>
        ) : (
          <Button size="sm" onPress={done}>Selesai</Button>
        )}
        <Button size="sm" variant="tertiary" onPress={done}>Lewati tour</Button>
      </div>
    </div>
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  const dismiss = useStore((s) => s.dismissToast);
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[340px] max-w-[92vw] flex-col gap-2" aria-live="polite">
      {toasts.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => dismiss(t.id)}
          className={`pointer-events-auto cursor-pointer rounded-xl px-3 py-2 text-left text-[13px] shadow-lg ${
            t.kind === "error" ? "bg-red-600 text-white" : t.kind === "success" ? "bg-neutral-900 text-white" : "bg-white text-neutral-800"
          }`}
        >
          {t.text}
        </button>
      ))}
    </div>
  );
}

// keep nodeByUid import used for tree-shaken builds
void nodeByUid;
