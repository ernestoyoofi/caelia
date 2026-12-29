import { create } from "zustand";
import type { CaeliaNode, Link, Telemetry, Workspace } from "./types";

export interface ToastItem { id: number; text: string; kind: "info" | "error" | "success" }

export interface MetricPoint {
  t: number;
  cpu: number;
  ram: number;
  rxRate: number; // bytes/s
  txRate: number;
}

interface State {
  workspace: Workspace | null;
  loading: boolean;
  error: string | null;
  user: string | null;
  selectedUid: string | null;
  selectedLinkId: string | null;
  selectedShapeId: string | null;
  selectedUids: string[];
  inspectorOpen: boolean;
  telemetry: Record<string, Telemetry>;
  history: Record<string, MetricPoint[]>; // last 5 minutes per node
  toasts: ToastItem[];
  pendingCable: { fromUid: string; fromPort: string } | null;
  createOpen: boolean;
  configOpen: boolean;
  consoleUid: string | null;
  consoleOpen: boolean;
  dragPos: Record<string, { x: number; y: number }>;
  onlineCount: number;
  tourStep: number; // -1 hidden
  theme: "system" | "light" | "dark";
  resolvedTheme: "light" | "dark";
  setWorkspace: (w: Workspace | null) => void;
  setLoading: (b: boolean) => void;
  setError: (e: string | null) => void;
  setUser: (u: string | null) => void;
  selectNode: (uid: string | null) => void;
  selectLink: (id: string | null) => void;
  selectShape: (id: string | null) => void;
  setTelemetry: (uid: string, t: Telemetry) => void;
  pushHistory: (uid: string, p: MetricPoint) => void;
  toast: (text: string, kind?: ToastItem["kind"]) => void;
  dismissToast: (id: number) => void;
  setPendingCable: (p: State["pendingCable"]) => void;
  setCreateOpen: (b: boolean) => void;
  setConfigOpen: (b: boolean) => void;
  setConsoleUid: (u: string | null) => void;
  setDragPos: (positions: { uid: string; x: number; y: number }[]) => void;
  setOnlineCount: (n: number) => void;
  setTourStep: (n: number) => void;
  setSelectedUids: (uids: string[]) => void;
  setTheme: (t: "system" | "light" | "dark") => void;
  setResolvedTheme: (t: "light" | "dark") => void;
}

export type ThemeMode = "system" | "light" | "dark";

let toastSeq = 1;
const HISTORY_MS = 5 * 60 * 1000;

const initialTheme = (): ThemeMode => {
  try {
    const v = localStorage.getItem("caelia_theme_mode");
    if (v === "system" || v === "light" || v === "dark") return v;
  } catch { /* ignore */ }
  return "system";
};

export const useStore = create<State>((set) => ({
  workspace: null,
  loading: true,
  error: null,
  user: null,
  selectedUid: null,
  selectedLinkId: null,
  selectedShapeId: null,
  selectedUids: [],
  inspectorOpen: false,
  telemetry: {},
  history: {},
  toasts: [],
  pendingCable: null,
  createOpen: false,
  configOpen: false,
  consoleUid: null,
  consoleOpen: false,
  dragPos: {},
  onlineCount: 1,
  tourStep: -1,
  theme: initialTheme(),
  resolvedTheme: "light",
  setWorkspace: (workspace) => set({ workspace, loading: false, error: null }),
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error, loading: false }),
  setUser: (user) => set({ user }),
  selectNode: (uid) =>
    set((s) => ({
      selectedUid: uid,
      selectedLinkId: null,
  selectedShapeId: null,
      inspectorOpen: !!uid,
      // Opening any panel closes the others: focus moves to the new one.
      configOpen: uid ? false : s.configOpen,
    })),
  selectLink: (id) => set((s) => ({ selectedLinkId: id, selectedUid: id ? null : s.selectedUid, selectedShapeId: id ? null : s.selectedShapeId, inspectorOpen: !!id, configOpen: id ? false : s.configOpen })),
  selectShape: (id) => set((s) => ({ selectedShapeId: id, selectedUid: id ? null : s.selectedUid, selectedLinkId: id ? null : s.selectedLinkId, inspectorOpen: !!id, configOpen: id ? false : s.configOpen })),
  setTelemetry: (uid, t) => set((s) => ({ telemetry: { ...s.telemetry, [uid]: t } })),
  pushHistory: (uid, p) =>
    set((s) => {
      const prev = s.history[uid] ?? [];
      const cutoff = p.t - HISTORY_MS;
      const next = [...prev.filter((x) => x.t >= cutoff), p];
      return { history: { ...s.history, [uid]: next } };
    }),
  toast: (text, kind = "info") => {
    const id = toastSeq++;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, text, kind }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), 6000);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  setPendingCable: (pendingCable) => set({ pendingCable }),
  setCreateOpen: (createOpen) => set({ createOpen }),
  setConfigOpen: (configOpen) =>
    set((s) =>
      configOpen
        ? { configOpen: true, inspectorOpen: false, selectedUid: null, selectedLinkId: null, selectedShapeId: null, selectedUids: [] }
        : { configOpen: false },
    ),
  // setConsoleUid(uid) opens that session; setConsoleUid(null) only hides
  // the terminal. The session (xterm buffer + websocket) stays alive so
  // reopening returns to the previous scrollback instead of a fresh boot.
  setConsoleUid: (consoleUid) =>
    set((s) => (consoleUid ? { consoleUid, consoleOpen: true } : { ...s, consoleOpen: false })),
  setOnlineCount: (onlineCount) => set({ onlineCount }),
  setDragPos: (positions) =>
    set((s) => {
      const next = { ...s.dragPos };
      for (const p of positions) next[p.uid] = { x: p.x, y: p.y };
      return { dragPos: next };
    }),
  setTourStep: (tourStep) => set({ tourStep }),
  setSelectedUids: (selectedUids) =>
    set((s) =>
      selectedUids.length > 1
        ? { selectedUids, configOpen: false, inspectorOpen: false, selectedUid: null, selectedLinkId: null, selectedShapeId: null }
        : { selectedUids, configOpen: s.configOpen },
    ),
  setTheme: (theme) => {
    try { localStorage.setItem("caelia_theme_mode", theme); } catch { /* ignore */ }
    set({ theme });
  },
  setResolvedTheme: (resolvedTheme) => set({ resolvedTheme }),
}));

export function nodeByUid(ws: Workspace | null, uid: string | null): CaeliaNode | undefined {
  return ws?.nodes.find((n) => n.uid === uid);
}
export function linkById(ws: Workspace | null, id: string | null): Link | undefined {
  return ws?.links.find((l) => l.id === id);
}
