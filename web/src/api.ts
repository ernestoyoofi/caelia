const TOKEN_KEY = "caelia_token";

export function getToken(): string {
  return localStorage.getItem(TOKEN_KEY) ?? "";
}
export function setToken(t: string) {
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  if (!res.ok) {
    throw new ApiError(res.status, body?.error ?? text ?? res.statusText);
  }
  return body as T;
}

export const api = {
  health: () => req<{ status: string }>("/api/health"),
  me: () => req<{ username: string }>("/api/auth/me"),
  setupStatus: () => req<{ needed: boolean }>("/api/auth/setup/status"),
  setup: (setupKey: string, username: string, password: string) =>
    req<{ token: string; username: string }>("/api/auth/setup", {
      method: "POST",
      body: JSON.stringify({ setup_key: setupKey, username, password }),
    }),
  login: (username: string, password: string) =>
    req<{ token: string; username: string; expires_at: string }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  logout: () => req("/api/auth/logout", { method: "POST", body: "{}" }),
  workspace: () => req<any>("/api/workspace"),
  profiles: () => req<any[]>("/api/profiles"),
  createNode: (body: unknown) => req<any>("/api/nodes", { method: "POST", body: JSON.stringify(body) }),
  patchNode: (uid: string, body: unknown) =>
    req<any>(`/api/nodes/${uid}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteNode: (uid: string) => req(`/api/nodes/${uid}`, { method: "DELETE" }),
  duplicateNode: (uid: string) => req(`/api/nodes/${uid}/duplicate`, { method: "POST", body: "{}" }),
  power: (uid: string, action: string) =>
    req(`/api/nodes/${uid}/power`, { method: "POST", body: JSON.stringify({ action }) }),
  batchPower: (uids: string[], action: string) =>
    req("/api/workspace/nodes/power", { method: "POST", body: JSON.stringify({ uids, action }) }),
  resetDisk: (uid: string) => req(`/api/nodes/${uid}/reset-disk`, { method: "POST", body: "{}" }),
  disks: (uid: string) => req<any[]>(`/api/nodes/${uid}/disks`),
  addDisk: (uid: string, sizeGb: number) =>
    req<any>(`/api/nodes/${uid}/disks`, { method: "POST", body: JSON.stringify({ size_gb: sizeGb }) }),
  deleteDisk: (uid: string, name: string) =>
    req(`/api/nodes/${uid}/disks/${encodeURIComponent(name)}`, { method: "DELETE" }),
  saveCloudInit: (uid: string, body: unknown) =>
    req<any>(`/api/nodes/${uid}/cloudinit`, { method: "POST", body: JSON.stringify(body) }),
  deleteCloudInit: (uid: string) =>
    req(`/api/nodes/${uid}/cloudinit`, { method: "DELETE" }),
  addPort: (uid: string, slot: string) =>
    req(`/api/nodes/${uid}/ports`, { method: "POST", body: JSON.stringify({ slot }) }),
  createLink: (body: unknown) => req<any>("/api/links", { method: "POST", body: JSON.stringify(body) }),
  patchLink: (id: string, body: unknown) =>
    req<any>(`/api/links/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteLink: (id: string) => req(`/api/links/${id}`, { method: "DELETE" }),
  groupRack: (body: unknown) => req<any>("/api/racks/group", { method: "POST", body: JSON.stringify(body) }),
  renameRack: (id: string, name: string) =>
    req(`/api/racks/${id}/rename`, { method: "POST", body: JSON.stringify({ name }) }),
  rackBounds: (id: string, bounds: { x: number; y: number; width: number; height: number; color?: string }) =>
    req(`/api/racks/${id}/bounds`, { method: "POST", body: JSON.stringify(bounds) }),
  ungroupRack: (id: string) => req(`/api/racks/${id}/ungroup`, { method: "POST", body: "{}" }),
  upsertShape: (body: unknown) => req<any>("/api/shapes", { method: "POST", body: JSON.stringify(body) }),
  deleteShape: (id: string) => req(`/api/shapes/${id}`, { method: "DELETE" }),
  archives: () => req<any[]>("/api/archives"),
  exportArchive: (body: unknown) =>
    req<{ job_id: string; status: string }>("/api/archive/export", { method: "POST", body: JSON.stringify(body) }),
  deleteArchive: (name: string) => req(`/api/archives/${encodeURIComponent(name)}`, { method: "DELETE" }),
  baseImages: () => req<any[]>("/api/base-images"),
  deleteBaseImage: (name: string) => req(`/api/base-images/${encodeURIComponent(name)}`, { method: "DELETE" }),
  storage: () => req<any>("/api/storage"),
  wgEndpoint: () => req<any>("/api/wg/endpoint"),
  wgSaveEndpoint: (endpoint: string) => req<any>("/api/wg/endpoint", { method: "POST", body: JSON.stringify({ endpoint }) }),
  wgClients: () => req<any[]>("/api/wg/clients"),
  wgCreateClient: (name: string, endpoint?: string) =>
    req<any>("/api/wg/clients", { method: "POST", body: JSON.stringify({ name, endpoint }) }),
  wgDeleteClient: (name: string) => req(`/api/wg/clients/${encodeURIComponent(name)}`, { method: "DELETE" }),
  tailnetStatus: () => req<any>("/api/tailnet/status"),
  job: (id: string) => req<any>(`/api/jobs/${id}`),
  events: (limit = 100) => req<any[]>(`/api/events?limit=${limit}`),
};

let eventsSocket: WebSocket | null = null;

export function bindEventsSocket(s: WebSocket | null) {
  eventsSocket = s;
}

// Relay ephemeral node positions to other connected devices while dragging.
export function sendDragPositions(positions: { uid: string; x: number; y: number }[]) {
  if (eventsSocket && eventsSocket.readyState === WebSocket.OPEN && positions.length) {
    eventsSocket.send(JSON.stringify({ type: "dragpos", positions }));
  }
}

export function eventsWsUrl(): string {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/api/ws/events?token=${encodeURIComponent(getToken())}`;
}

export function ttyWsUrl(uid: string): string {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/api/ws/tty/${uid}?token=${encodeURIComponent(getToken())}`;
}
