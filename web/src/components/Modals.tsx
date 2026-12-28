import { useEffect, useRef, useState } from "react";
import { Button, Chip, Input, Label, ListBox, Modal, Select, TextField } from "@heroui/react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api, ttyWsUrl } from "../api";
import { useStore } from "../store";
import type { ArchiveInfo, Profile } from "../types";

// Stable empty array: a fresh [] literal from a Zustand selector would
// look like new state on every render and loop (React error #185).
const EMPTY_PROFILES: Profile[] = [];

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] font-medium text-neutral-500">{label}</span>
      {children}
    </label>
  );
}

const inputCls = "w-full rounded-lg border border-neutral-200 px-2.5 py-2 text-[13px] outline-none focus:border-neutral-400";

export function CreateNodeModal({ onChanged }: { onChanged: () => Promise<void> }) {
  const open = useStore((s) => s.createOpen);
  const setOpen = useStore((s) => s.setCreateOpen);
  const profiles = useStore((s) => s.workspace?.profiles ?? EMPTY_PROFILES);
  const toast = useStore((s) => s.toast);
  const [profileId, setProfileId] = useState<string>("");
  const [name, setName] = useState("");
  const [customOpts, setCustomOpts] = useState("");
  const [busy, setBusy] = useState(false);
  // Machine Wizard (compute only)
  const [wizUser, setWizUser] = useState("");
  const [wizPass, setWizPass] = useState("");
  const [wizDnsInt, setWizDnsInt] = useState("");
  const [wizDnsSrv, setWizDnsSrv] = useState("");
  const [wizAddr, setWizAddr] = useState("");
  const [wizMode, setWizMode] = useState("static");

  const profile: Profile | undefined = profiles.find((p) => p.id === profileId);
  const isCompute = profile?.type === "compute";

  useEffect(() => {
    if (open && !profileId && profiles.length) {
      const firstCompute = profiles.find((p) => p.type === "compute");
      setProfileId((firstCompute ?? profiles[0]).id);
    }
  }, [open, profiles, profileId]);

  const submit = async () => {
    if (!profileId) return;
    setBusy(true);
    try {
      const body: any = { profile: profileId, name: name || undefined, custom_qemu_opts: customOpts || undefined };
      if (isCompute && (wizUser || wizAddr)) {
        body.wizard = {
          username: wizUser,
          password: wizPass,
          dns_internal: wizDnsInt,
          dns_server: wizDnsSrv,
          ports: [{ port_id: "p0", guest_iface: profile?.ports[0]?.guest_iface ?? "eth0", mode: wizMode, address: wizAddr }],
        };
      }
      await api.createNode(body);
      toast("Node dibuat", "success");
      setOpen(false);
      setName("");
      setCustomOpts("");
      await onChanged();
    } catch (e: any) {
      toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const close = (v: boolean) => setOpen(v);

  return (
    <Modal>
      <Modal.Backdrop isOpen={open} onOpenChange={close}>
        <Modal.Container>
          <Modal.Dialog className="sm:max-w-[520px]">
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>Create Node</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <div className="space-y-3">
                <div>
                  <Label className="mb-1 block text-[12px] font-medium text-neutral-500">Tipe &amp; profil hardware</Label>
                  <Select
                    className="w-full"
                    placeholder="Pilih profil"
                    value={profileId || null}
                    onChange={(v) => setProfileId(String(v ?? ""))}
                  >
                    <Select.Trigger>
                      <Select.Value />
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover>
                      <ListBox>
                        {(["router", "switch", "compute", "passive", "custom"] as const).map((t) => {
                          const items = profiles.filter((p) => p.type === t);
                          if (!items.length) return null;
                          return (
                            <ListBox.Section key={t}>
                              <span className="block px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">{t}</span>
                              {items.map((p) => (
                                <ListBox.Item key={p.id} id={p.id} textValue={p.label}>
                                  {p.label}
                                  <span className="text-neutral-400"> · {p.cpu ? `${p.cpu} vCPU/${p.ram_mb}MB` : "pasif"} · {p.ports.length} port{p.locked ? " · locked" : ""}</span>
                                  <ListBox.ItemIndicator />
                                </ListBox.Item>
                              ))}
                            </ListBox.Section>
                          );
                        })}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                  {profile ? (
                    <p className="mt-1 text-[12px] text-neutral-500">
                      Firmware {profile.firmware} · machine {profile.machine} · NIC {profile.nic_model || "-"} ·
                      port: {profile.ports.map((p) => p.ui_label).join(", ") || "(atur manual)"}
                    </p>
                  ) : null}
                </div>

                <Field label="Nama (opsional, bisa kosong)">
                  <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Otomatis: &lt;Profil&gt; - Node&lt;N&gt;" />
                </Field>

                {isCompute ? (
                  <div className="rounded-xl bg-neutral-50 p-3">
                    <p className="mb-2 text-[12px] font-semibold">Machine Wizard (mini cloud-init, opsional)</p>
                    <div className="grid grid-cols-2 gap-2">
                      <TextField aria-label="Username wizard"><Label className="sr-only">Username</Label><Input placeholder="Username" value={wizUser} onChange={(e) => setWizUser((e.target as HTMLInputElement).value)} /></TextField>
                      <TextField aria-label="Password wizard"><Label className="sr-only">Password</Label><Input type="password" placeholder="Password" value={wizPass} onChange={(e) => setWizPass((e.target as HTMLInputElement).value)} /></TextField>
                      <input className={inputCls} value={wizDnsInt} onChange={(e) => setWizDnsInt(e.target.value)} placeholder="DNS internal (lab.local)" />
                      <input className={inputCls} value={wizDnsSrv} onChange={(e) => setWizDnsSrv(e.target.value)} placeholder="DNS server (1.1.1.1)" />
                      <select className={`${inputCls} cursor-pointer`} value={wizMode} onChange={(e) => setWizMode(e.target.value)} aria-label="Mode IP">
                        <option value="static">IP statis</option>
                        <option value="dhcp">DHCP</option>
                      </select>
                      <input className={inputCls} value={wizAddr} onChange={(e) => setWizAddr(e.target.value)} placeholder="192.168.1.1/24" />
                    </div>
                  </div>
                ) : null}

                <Field label={profile?.type === "custom" ? "Custom QEMU options (bebas, ethernet manual)" : "Custom QEMU options (opsional, area ethernet dikelola Caelia)"}>
                  <textarea className={`${inputCls} mono`} rows={2} value={customOpts} onChange={(e) => setCustomOpts(e.target.value)} placeholder="-cpu host" />
                </Field>
              </div>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="secondary" slot="close">Batal</Button>
              <Button isDisabled={busy || !profileId} onPress={() => void submit()}>{busy ? "Membuat..." : "Create node"}</Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

export function ArchivesModal({ onChanged }: { onChanged: () => Promise<void> }) {
  const open = useStore((s) => s.archivesOpen);
  const setOpen = useStore((s) => s.setArchivesOpen);
  const toast = useStore((s) => s.toast);
  const [archives, setArchives] = useState<ArchiveInfo[]>([]);
  const [name, setName] = useState("");
  const [includeVolumes, setIncludeVolumes] = useState(false);
  const [stripSecrets, setStripSecrets] = useState(false);
  const [encrypt, setEncrypt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [jobMsg, setJobMsg] = useState("");
  const importFile = useRef<HTMLInputElement>(null);
  const openKeyFile = useRef<HTMLInputElement>(null);

  const load = async () => {
    try { setArchives((await api.archives()) as ArchiveInfo[]); } catch { /* keep */ }
  };
  useEffect(() => { if (open) void load(); }, [open]);

  const doExport = async () => {
    setBusy(true);
    setJobMsg("VM yang hidup dibekukan, arsip ditulis di host...");
    try {
      const { job_id } = await api.exportArchive({ name: name || undefined, include_volumes: includeVolumes, strip_secrets: stripSecrets, encrypt });
      const timer = setInterval(async () => {
        try {
          const job = await api.job(job_id);
          setJobMsg(job.message || job.status);
          if (job.status === "succeeded" || job.status === "failed") {
            clearInterval(timer);
            setBusy(false);
            toast(job.status === "succeeded" ? `Export selesai: ${job.message}` : `Export gagal: ${job.message}`, job.status === "succeeded" ? "success" : "error");
            await load();
          }
        } catch { /* retry next tick */ }
      }, 1500);
    } catch (e: any) {
      setBusy(false);
      toast(e.message, "error");
    }
  };

  const doImport = async () => {
    const f = importFile.current?.files?.[0];
    if (!f) { toast("Pilih file .caeliaboard dulu", "error"); return; }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", f);
      const kf = openKeyFile.current?.files?.[0];
      if (kf) fd.append("open_file", kf);
      const res = await fetch("/api/archive/import", { method: "POST", body: fd, credentials: "same-origin" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? res.statusText);
      toast("Import selesai, workspace dijalankan sesuai state saat export", "success");
      await onChanged();
    } catch (e: any) {
      toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal>
      <Modal.Backdrop isOpen={open} onOpenChange={setOpen}>
        <Modal.Container>
          <Modal.Dialog className="sm:max-w-[560px]">
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>Backup &amp; Arsip</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <div className="space-y-4">
                <div className="rounded-xl bg-neutral-50 p-3">
                  <p className="mb-2 text-[12px] font-semibold">Export (tersimpan di host)</p>
                  <div className="space-y-2">
                    <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Nama arsip (opsional)" />
                    <label className="flex cursor-pointer items-center gap-2 text-[13px]"><input type="checkbox" className="size-4 cursor-pointer accent-neutral-900" checked={includeVolumes} onChange={(e) => setIncludeVolumes(e.target.checked)} /> Sertakan semua volumes (disk qcow2)</label>
                    <label className="flex cursor-pointer items-center gap-2 text-[13px]"><input type="checkbox" className="size-4 cursor-pointer accent-neutral-900" checked={stripSecrets} onChange={(e) => setStripSecrets(e.target.checked)} /> Strip secrets (password wizard &amp; private key)</label>
                    <label className="flex cursor-pointer items-center gap-2 text-[13px]"><input type="checkbox" className="size-4 cursor-pointer accent-neutral-900" checked={encrypt} onChange={(e) => setEncrypt(e.target.checked)} /> Enkripsi age (.key + .open)</label>
                    <Button size="sm" isDisabled={busy} onPress={() => void doExport()}>{busy ? "Memproses..." : "Export sekarang"}</Button>
                    {jobMsg ? <p className="text-[12px] text-neutral-500">{jobMsg}</p> : null}
                    <p className="text-[11px] text-neutral-400">Selama export semua VM hidup dibekukan dan aksi lain diblokir; setelah file selesai ditulis, VM lanjut otomatis setelah jeda 10 detik.</p>
                  </div>
                </div>

                <div>
                  <p className="mb-2 text-[12px] font-semibold">Arsip di host</p>
                  {archives.length === 0 ? (
                    <p className="text-[13px] text-neutral-500">Belum ada arsip. Export pertama akan muncul di sini dan bisa diunduh atau dihapus.</p>
                  ) : (
                    <ul className="divide-y divide-neutral-100 rounded-xl border border-neutral-100">
                      {archives.map((a) => (
                        <li key={a.name} className="flex items-center gap-2 px-3 py-2">
                          <span className="mono min-w-0 flex-1 truncate text-[12px]">{a.name}</span>
                          <span className="text-[11px] text-neutral-400">{(a.size / 1024).toFixed(0)} KB</span>
                          <Button size="sm" variant="secondary" onPress={() => { window.location.href = `/api/archives/${encodeURIComponent(a.name)}/download`; }}>Download</Button>
                          <Button size="sm" variant="tertiary" className="text-red-600" onPress={async () => { await api.deleteArchive(a.name); await load(); toast("Arsip dihapus", "success"); }}>Hapus</Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-xl bg-neutral-50 p-3">
                  <p className="mb-2 text-[12px] font-semibold">Import .caeliaboard / .key.caeliaboard</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <input ref={importFile} type="file" accept=".caeliaboard" className="text-[12px]" aria-label="File arsip" />
                    <input ref={openKeyFile} type="file" accept=".caeliaboard" className="text-[12px]" aria-label="File kunci open" />
                    <Button size="sm" isDisabled={busy} onPress={() => void doImport()}>Import &amp; jalankan</Button>
                  </div>
                  <p className="mt-1 text-[11px] text-neutral-400">Untuk arsip terenkripsi, sertakan juga file .open.caeliaboard sebagai kunci.</p>
                </div>
              </div>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="secondary" slot="close">Tutup</Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

export function TerminalModal() {
  const uid = useStore((s) => s.consoleUid);
  const setUid = useStore((s) => s.setConsoleUid);
  const ws = useStore((s) => s.workspace);
  const ref = useRef<HTMLDivElement>(null);
  const node = ws?.nodes.find((n) => n.uid === uid);

  useEffect(() => {
    if (!uid || !ref.current) return;
    const term = new XTerm({ fontSize: 13, theme: { background: "#111111", foreground: "#e8e8e8" }, cursorBlink: true });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(ref.current);
    fit.fit();
    const wsock = new WebSocket(ttyWsUrl(uid));
    wsock.binaryType = "arraybuffer";
    wsock.onopen = () => term.write("\r\n\u001b[90m[console terhubung ke serial QEMU]\u001b[0m\r\n");
    wsock.onmessage = (e) => {
      if (e.data instanceof ArrayBuffer) term.write(new Uint8Array(e.data));
      else term.write(String(e.data));
    };
    wsock.onerror = () => term.write("\r\n\u001b[31m[websocket console error]\u001b[0m\r\n");
    const disp = term.onData((d) => {
      if (wsock.readyState === WebSocket.OPEN) wsock.send(new TextEncoder().encode(d));
    });
    const ro = new ResizeObserver(() => { try { fit.fit(); } catch { /* noop */ } });
    ro.observe(ref.current);
    return () => { ro.disconnect(); disp.dispose(); wsock.close(); term.dispose(); };
  }, [uid]);

  return (
    <Modal>
      <Modal.Backdrop isOpen={!!uid} onOpenChange={(v) => { if (!v) setUid(null); }}>
        <Modal.Container size="lg">
          <Modal.Dialog className="sm:max-w-[860px]">
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>Console: {node?.name ?? uid}</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <div ref={ref} className="h-[420px] w-full overflow-hidden rounded-xl bg-neutral-900 p-2" />
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}
