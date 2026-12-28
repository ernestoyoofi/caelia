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
  inspectorOpen: boolean;
  telemetry: Record<string, Telemetry>;
  history: Record<string, MetricPoint[]>; // last 5 minutes per node
  toasts: ToastItem[];
  pendingCable: { fromUid: string; fromPort: string } | null;
  createOpen: boolean;
  configOpen: boolean;
  consoleUid: string | null;
  tourStep: number; // -1 hidden
  theme: "light" | "dark";
  setWorkspace: (w: Workspace | null) => void;
  setLoading: (b: boolean) => void;
  setError: (e: string | null) => void;
  setUser: (u: string | null) => void;
  selectNode: (uid: string | null) => void;
  selectLink: (id: string | null) => void;
  setTelemetry: (uid: string, t: Telemetry) => void;
  pushHistory: (uid: string, p: MetricPoint) => void;
  toast: (text: string, kind?: ToastItem["kind"]) => void;
  dismissToast: (id: number) => void;
  setPendingCable: (p: State["pendingCable"]) => void;
  setCreateOpen: (b: boolean) => void;
  setConfigOpen: (b: boolean) => void;
  setConsoleUid: (u: string | null) => void;
  setTourStep: (n: number) => void;
  setTheme: (t: "light" | "dark") => void;
}

let toastSeq = 1;
const HISTORY_MS = 5 * 60 * 1000;

const initialTheme = (): "light" | "dark" =>
  typeof localStorage !== "undefined" && localStorage.getItem("caelia_theme") === "dark" ? "dark" : "light";

export const useStore = create<State>((set) => ({
  workspace: null,
  loading: true,
  error: null,
  user: null,
  selectedUid: null,
  selectedLinkId: null,
  inspectorOpen: false,
  telemetry: {},
  history: {},
  toasts: [],
  pendingCable: null,
  createOpen: false,
  configOpen: false,
  consoleUid: null,
  tourStep: -1,
  theme: initialTheme(),
  setWorkspace: (workspace) => set({ workspace, loading: false, error: null }),
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error, loading: false }),
  setUser: (user) => set({ user }),
  selectNode: (uid) =>
    set((s) => ({ selectedUid: uid, selectedLinkId: uid ? s.selectedLinkId : null, inspectorOpen: !!uid })),
  selectLink: (id) => set({ selectedLinkId: id, inspectorOpen: !!id }),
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
  setConfigOpen: (configOpen) => set({ configOpen }),
  setConsoleUid: (consoleUid) => set({ consoleUid }),
  setTourStep: (tourStep) => set({ tourStep }),
  setTheme: (theme) => {
    try { localStorage.setItem("caelia_theme", theme); } catch { /* ignore */ }
    set({ theme });
  },
}));

export function nodeByUid(ws: Workspace | null, uid: string | null): CaeliaNode | undefined {
  return ws?.nodes.find((n) => n.uid === uid);
}
export function linkById(ws: Workspace | null, id: string | null): Link | undefined {
  return ws?.links.find((l) => l.id === id);
}
