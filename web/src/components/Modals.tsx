import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Button } from "@heroui/react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { FaTowerBroadcast, FaNetworkWired, FaLaptop, FaWrench } from "react-icons/fa6";
import Xmark from "@gravity-ui/icons/Xmark";
import ArrowLeft from "@gravity-ui/icons/ArrowLeft";
import ArrowRight from "@gravity-ui/icons/ArrowRight";
import { api, ttyWsUrl } from "../api";
import { useStore } from "../store";
import type { ArchiveInfo, Profile } from "../types";

const EMPTY_PROFILES: Profile[] = [];

type Category = "router" | "switch" | "compute" | "custom";
type CustomMode = "blank" | "manual" | "template";

const CATEGORIES: { id: Category; title: string; desc: string; Icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "router", title: "Router", desc: "CHR, OpenWrt, FRR with fixed hardware profiles", Icon: FaTowerBroadcast },
  { id: "switch", title: "Switch", desc: "Managed switch VM or unmanaged Linux bridge", Icon: FaNetworkWired },
  { id: "compute", title: "Machine", desc: "Alpine laptop, PC, or server", Icon: FaLaptop },
  { id: "custom", title: "Custom", desc: "Blank canvas: your own QEMU options, your rules", Icon: FaWrench },
];

const inputCls = "w-full rounded-lg border border-neutral-200 px-2.5 py-2 text-[13px] outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100";

export function CreateNodeModal({ onChanged }: { onChanged: () => Promise<void> }) {
  const open = useStore((s) => s.createOpen);
  const setOpen = useStore((s) => s.setCreateOpen);
  const profiles = useStore((s) => s.workspace?.profiles ?? EMPTY_PROFILES);
  const toast = useStore((s) => s.toast);
  const [step, setStep] = useState(0);
  const [category, setCategory] = useState<Category>("compute");
  const [profileId, setProfileId] = useState("");
  const [customMode, setCustomMode] = useState<CustomMode>("blank");
  const [templateId, setTemplateId] = useState("");
  const [name, setName] = useState("");
  const [image, setImage] = useState("");
  const [customOpts, setCustomOpts] = useState("");
  const [busy, setBusy] = useState(false);
  // Machine Wizard (compute only, on summary step)
  const [wizUser, setWizUser] = useState("");
  const [wizPass, setWizPass] = useState("");
  const [wizDnsInt, setWizDnsInt] = useState("");
  const [wizDnsSrv, setWizDnsSrv] = useState("");
  const [wizAddr, setWizAddr] = useState("");
  const [wizMode, setWizMode] = useState("static");

  useEffect(() => {
    if (open) {
      setStep(0);
      setCategory("compute");
      setProfileId("");
      setCustomMode("blank");
      setTemplateId("");
      setName("");
      setImage("");
      setCustomOpts("");
    }
  }, [open]);

  const profile = profiles.find((p) => p.id === profileId);
  const template = profiles.find((p) => p.id === templateId);
  const isCustom = category === "custom";
  const stepCount = isCustom ? 3 : 3; // category, profile|config, summary

  const summaryProfile = isCustom
    ? customMode === "template" ? template : undefined
    : profile;

  const submit = async () => {
    setBusy(true);
    try {
      const body: any = {};
      if (isCustom) {
        body.profile = "custom-node";
        if (customMode === "blank") {
          body.image = "";
        } else if (customMode === "manual") {
          body.image = image || undefined;
          body.custom_qemu_opts = customOpts || undefined;
        } else {
          body.image = template?.image || undefined;
          body.custom_qemu_opts = customOpts || undefined;
        }
      } else {
        body.profile = profileId;
        if (image) body.image = image;
        if (customOpts) body.custom_qemu_opts = customOpts;
      }
      if (name) body.name = name;
      if (category === "compute" && !isCustom && (wizUser || wizAddr)) {
        body.wizard = {
          username: wizUser,
          password: wizPass,
          dns_internal: wizDnsInt,
          dns_server: wizDnsSrv,
          ports: [{ port_id: "p0", guest_iface: profile?.ports[0]?.guest_iface ?? "eth0", mode: wizMode, address: wizAddr }],
        };
      }
      await api.createNode(body);
      toast("Node created", "success");
      setOpen(false);
      await onChanged();
    } catch (e: any) {
      toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const next = () => setStep((s) => Math.min(s + 1, stepCount - 1));
  const back = () => setStep((s) => Math.max(s - 1, 0));

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }}
          role="dialog" aria-modal="true" aria-label="Create node"
        >
          <div className="absolute inset-0 bg-black/30" onClick={() => setOpen(false)} />
          <motion.div
            initial={{ y: 24, opacity: 0, scale: 0.98 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 12, opacity: 0, scale: 0.98 }}
            transition={{ duration: 0.22, ease: "easeOut" }}
            className="relative max-h-[92vh] w-full max-w-[560px] overflow-y-auto rounded-3xl bg-white shadow-2xl dark:bg-neutral-900 dark:text-neutral-100"
          >
            <div className="flex items-center justify-between px-6 pt-5">
              <div>
                <h2 className="text-[17px] font-semibold tracking-tight">New Node</h2>
                <p className="text-[12px] text-neutral-400">Step {step + 1} of {stepCount}</p>
              </div>
              <button type="button" aria-label="Close" className="cursor-pointer rounded-full p-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-800" onClick={() => setOpen(false)}>
                <Xmark className="size-4" />
              </button>
            </div>

            <div className="px-6 pb-6 pt-2">
              <AnimatePresence mode="wait" initial={false}>
                {step === 0 ? (
                  <motion.div key="cat" initial={{ x: 28, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: -28, opacity: 0 }} transition={{ duration: 0.2 }}>
                    <p className="mb-3 text-[15px] font-medium">Which do you want?</p>
                    <div className="grid grid-cols-2 gap-2.5">
                      {CATEGORIES.map(({ id, title, desc, Icon }) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => { setCategory(id); if (id !== "custom") { const f = profiles.find((p) => p.type === id); setProfileId(f?.id ?? ""); } next(); }}
                          className={`cursor-pointer rounded-2xl border p-4 text-left transition hover:border-neutral-400 dark:hover:border-neutral-500 ${category === id ? "border-neutral-900 bg-neutral-50 dark:border-neutral-100 dark:bg-neutral-800" : "border-neutral-200 dark:border-neutral-700"}`}
                        >
                          <Icon className="size-6 text-neutral-700 dark:text-neutral-200" />
                          <span className="mt-2 block text-[14px] font-semibold">{title}</span>
                          <span className="mt-0.5 block text-[12px] leading-snug text-neutral-500">{desc}</span>
                          <span className="mt-2 block text-[11px] text-neutral-400">
                            {id === "custom" ? "free configuration" : `${profiles.filter((p) => p.type === id).length} hardware types`}
                          </span>
                        </button>
                      ))}
                    </div>
                  </motion.div>
                ) : step === 1 && !isCustom ? (
                  <motion.div key="prof" initial={{ x: 28, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: -28, opacity: 0 }} transition={{ duration: 0.2 }}>
                    <p className="mb-1 text-[15px] font-medium">Choose the hardware type</p>
                    <p className="mb-3 text-[12px] text-neutral-400">Ports, firmware, and machine follow the real device and stay locked.</p>
                    <div className="space-y-2">
                      {profiles.filter((p) => p.type === category).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => setProfileId(p.id)}
                          className={`flex w-full cursor-pointer items-center justify-between rounded-2xl border px-4 py-3 text-left transition ${profileId === p.id ? "border-neutral-900 bg-neutral-50 dark:border-neutral-100 dark:bg-neutral-800" : "border-neutral-200 hover:border-neutral-400 dark:border-neutral-700"}`}
                        >
                          <span>
                            <span className="block text-[14px] font-semibold">{p.label}</span>
                            <span className="block text-[12px] text-neutral-500">
                              {p.ports.length} port{p.ports.length === 1 ? "" : "s"}: {p.ports.map((x) => x.ui_label).join(", ") || "-"}
                            </span>
                          </span>
                          <span className="text-right text-[12px] text-neutral-500">
                            {p.cpu ? `${p.cpu} vCPU · ${p.ram_mb} MB` : "passive · 0 MB"}
                            <span className="block">{p.firmware} · {p.machine}{p.locked ? " · locked" : ""}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </motion.div>
                ) : step === 1 && isCustom ? (
                  <motion.div key="cust" initial={{ x: 28, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: -28, opacity: 0 }} transition={{ duration: 0.2 }}>
                    <p className="mb-1 text-[15px] font-medium">How should the custom node start?</p>
                    <p className="mb-3 text-[12px] text-neutral-400">Custom nodes are not hardware-locked. Ethernet is yours to define.</p>
                    <div className="space-y-2">
                      {([
                        ["blank", "Blank config", "Start empty: no image and no ports. Delete anything a template would add."],
                        ["manual", "Set my own config", "Type your own QEMU options and base image filename."],
                        ["template", "Use a template config", "Start from a hardware profile, then adjust the options freely."],
                      ] as [CustomMode, string, string][]).map(([mode, title, desc]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setCustomMode(mode)}
                          className={`block w-full cursor-pointer rounded-2xl border px-4 py-3 text-left transition ${customMode === mode ? "border-neutral-900 bg-neutral-50 dark:border-neutral-100 dark:bg-neutral-800" : "border-neutral-200 hover:border-neutral-400 dark:border-neutral-700"}`}
                        >
                          <span className="block text-[14px] font-semibold">{title}</span>
                          <span className="block text-[12px] text-neutral-500">{desc}</span>
                        </button>
                      ))}
                    </div>
                    {customMode === "manual" ? (
                      <div className="mt-3 space-y-2">
                        <input className={inputCls} value={image} onChange={(e) => setImage(e.target.value)} placeholder="Base image filename (e.g. alpine-virt.qcow2)" aria-label="Base image filename" />
                        <textarea className={`${inputCls} mono`} rows={3} value={customOpts} onChange={(e) => setCustomOpts(e.target.value)} placeholder="-netdev user,id=n0 -device virtio-net-pci,netdev=n0 -drive ... " aria-label="Custom QEMU options" />
                      </div>
                    ) : null}
                    {customMode === "template" ? (
                      <div className="mt-3 space-y-2">
                        <select className={`${inputCls} cursor-pointer`} value={templateId} onChange={(e) => setTemplateId(e.target.value)} aria-label="Template profile">
                          <option value="">Select a template profile...</option>
                          {profiles.filter((p) => p.type !== "custom").map((p) => (
                            <option key={p.id} value={p.id}>{p.label} ({p.type})</option>
                          ))}
                        </select>
                        <textarea className={`${inputCls} mono`} rows={2} value={customOpts} onChange={(e) => setCustomOpts(e.target.value)} placeholder="Extra QEMU options on top of the template (optional)" aria-label="Extra QEMU options" />
                      </div>
                    ) : null}
                  </motion.div>
                ) : (
                  <motion.div key="sum" initial={{ x: 28, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: -28, opacity: 0 }} transition={{ duration: 0.2 }}>
                    <p className="mb-3 text-[15px] font-medium">Review before creating</p>
                    <div className="space-y-1 text-[13px]">
                      <SumRow k="Category" v={isCustom ? `Custom (${customMode})` : category} />
                      <SumRow k="Hardware" v={summaryProfile ? summaryProfile.label : isCustom ? "Custom Node" : "-"} />
                      {summaryProfile ? <SumRow k="Firmware / machine" v={`${summaryProfile.firmware} · ${summaryProfile.machine} · NIC ${summaryProfile.nic_model || "-"}`} /> : null}
                      {summaryProfile ? <SumRow k="CPU / RAM" v={`${summaryProfile.cpu} vCPU · ${summaryProfile.ram_mb} MB`} /> : null}
                      {summaryProfile ? <SumRow k="Ports" v={summaryProfile.ports.map((p) => p.ui_label).join(", ") || "none (manual)"} /> : null}
                      <SumRow k="Base image" v={image || template?.image || summaryProfile?.image || "(none)"} />
                      {summaryProfile?.locked ? <SumRow k="Hardware lock" v="Locked to this profile. To change ports, create a new node." /> : null}
                    </div>

                    <div className="mt-4 space-y-2">
                      <label className="block">
                        <span className="mb-1 block text-[12px] text-neutral-500">Node name (optional)</span>
                        <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Auto: <Profile> - Node<N>" />
                      </label>
                      {!isCustom && customOpts !== undefined ? (
                        <label className="block">
                          <span className="mb-1 block text-[12px] text-neutral-500">Extra QEMU options (optional, ethernet managed by Caelia)</span>
                          <textarea className={`${inputCls} mono`} rows={2} value={customOpts} onChange={(e) => setCustomOpts(e.target.value)} placeholder="-cpu host" />
                        </label>
                      ) : null}
                      {category === "compute" && !isCustom ? (
                        <div className="rounded-2xl bg-neutral-50 p-3 dark:bg-neutral-800/60">
                          <p className="mb-2 text-[12px] font-semibold">Machine Wizard (optional mini cloud-init)</p>
                          <div className="grid grid-cols-2 gap-2">
                            <input className={inputCls} value={wizUser} onChange={(e) => setWizUser(e.target.value)} placeholder="Username" aria-label="Wizard username" />
                            <input className={inputCls} type="password" value={wizPass} onChange={(e) => setWizPass(e.target.value)} placeholder="Password" aria-label="Wizard password" />
                            <input className={inputCls} value={wizDnsInt} onChange={(e) => setWizDnsInt(e.target.value)} placeholder="Internal DNS (lab.local)" aria-label="Internal DNS" />
                            <input className={inputCls} value={wizDnsSrv} onChange={(e) => setWizDnsSrv(e.target.value)} placeholder="DNS server (1.1.1.1)" aria-label="DNS server" />
                            <select className={`${inputCls} cursor-pointer`} value={wizMode} onChange={(e) => setWizMode(e.target.value)} aria-label="IP mode">
                              <option value="static">Static IP</option>
                              <option value="dhcp">DHCP</option>
                            </select>
                            <input className={inputCls} value={wizAddr} onChange={(e) => setWizAddr(e.target.value)} placeholder="192.168.1.1/24" aria-label="Static address" />
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              <div className="mt-5 flex items-center gap-2">
                {step > 0 ? (
                  <Button size="sm" variant="secondary" className="rounded-full" onPress={back}>
                    <ArrowLeft className="size-4" /> Back
                  </Button>
                ) : null}
                <div className="flex-1" />
                {step < stepCount - 1 ? (
                  <Button size="sm" className="rounded-full bg-neutral-900 text-white dark:bg-white dark:text-neutral-900" isDisabled={step === 1 && !isCustom && !profileId} onPress={next}>
                    Continue <ArrowRight className="size-4" />
                  </Button>
                ) : (
                  <Button size="sm" className="rounded-full bg-neutral-900 text-white dark:bg-white dark:text-neutral-900" isDisabled={busy || (!isCustom && !profileId) || (isCustom && customMode === "template" && !templateId)} onPress={() => void submit()}>
                    {busy ? "Creating..." : "Create node"}
                  </Button>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

function SumRow({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between rounded-lg bg-neutral-50 px-3 py-1.5 dark:bg-neutral-800/60">
      <span className="text-neutral-500">{k}</span>
      <span className="font-medium">{v}</span>
    </div>
  );
}

function fmtSize(n: number): string {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB"];
  let v = n, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(1)} ${u[i]}`;
}

export function ConfigSheet({ onChanged }: { onChanged: () => Promise<void> }) {
  const open = useStore((s) => s.configOpen);
  const setOpen = useStore((s) => s.setConfigOpen);
  const toast = useStore((s) => s.toast);
  const [archives, setArchives] = useState<ArchiveInfo[]>([]);
  const [images, setImages] = useState<{ name: string; size: number; modified_at: string }[]>([]);
  const [storage, setStorage] = useState<any>(null);
  const [name, setName] = useState("");
  const [includeVolumes, setIncludeVolumes] = useState(false);
  const [stripSecrets, setStripSecrets] = useState(false);
  const [encrypt, setEncrypt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [jobMsg, setJobMsg] = useState("");
  const importFile = useRef<HTMLInputElement>(null);
  const openKeyFile = useRef<HTMLInputElement>(null);
  const imageFile = useRef<HTMLInputElement>(null);

  const load = async () => {
    try { setArchives((await api.archives()) as ArchiveInfo[]); } catch { /* keep */ }
    try { setImages(await api.baseImages()); } catch { /* keep */ }
    try { setStorage(await api.storage()); } catch { /* keep */ }
  };
  useEffect(() => { if (open) void load(); }, [open]);

  const doExport = async () => {
    setBusy(true);
    setJobMsg("Freezing running VMs and writing the archive on the host...");
    try {
      const { job_id } = await api.exportArchive({ name: name || undefined, include_volumes: includeVolumes, strip_secrets: stripSecrets, encrypt });
      const timer = setInterval(async () => {
        try {
          const job = await api.job(job_id);
          setJobMsg(job.message || job.status);
          if (job.status === "succeeded" || job.status === "failed") {
            clearInterval(timer);
            setBusy(false);
            toast(job.status === "succeeded" ? `Export finished: ${job.message}` : `Export failed: ${job.message}`, job.status === "succeeded" ? "success" : "error");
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
    if (!f) { toast("Select a .caeliaboard file first", "error"); return; }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", f);
      const kf = openKeyFile.current?.files?.[0];
      if (kf) fd.append("open_file", kf);
      const res = await fetch("/api/archive/import", { method: "POST", body: fd, credentials: "same-origin" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? res.statusText);
      toast("Import finished. Workspace re-run from the exported state.", "success");
      await onChanged();
      await load();
    } catch (e: any) {
      toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const doUploadImage = async () => {
    const f = imageFile.current?.files?.[0];
    if (!f) { toast("Select an image file first (.qcow2, .img, .vmdk)", "error"); return; }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", f);
      const res = await fetch("/api/base-images", { method: "POST", body: fd, credentials: "same-origin" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? res.statusText);
      toast(`Base image uploaded: ${body.name}`, "success");
      await load();
    } catch (e: any) {
      toast(e.message, "error");
    } finally {
      setBusy(false);
      if (imageFile.current) imageFile.current.value = "";
    }
  };

  return (
    <AnimatePresence>
      {open ? (
        <>
          <motion.div className="fixed inset-0 z-40 bg-black/20" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setOpen(false)} />
          <motion.aside
            initial={{ x: 440 }} animate={{ x: 0 }} exit={{ x: 440 }} transition={{ type: "spring", damping: 30, stiffness: 300 }}
            className="fixed right-0 top-0 z-50 flex h-full w-[420px] max-w-[94vw] flex-col bg-white shadow-2xl dark:bg-neutral-900 dark:text-neutral-100"
            aria-label="Config"
          >
            <div className="flex items-center justify-between border-b border-neutral-100 px-5 py-4 dark:border-neutral-800">
              <h2 className="text-[16px] font-semibold tracking-tight">Config</h2>
              <button type="button" aria-label="Close config" className="cursor-pointer rounded-full p-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-800" onClick={() => setOpen(false)}>
                <Xmark className="size-4" />
              </button>
            </div>
            <div className="scroll-thin flex-1 overflow-y-auto px-5 py-4">
              <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Export / Import</h3>
              <div className="space-y-2.5 rounded-2xl bg-neutral-50 p-3.5 dark:bg-neutral-800/60">
                <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Archive name (optional)" aria-label="Archive name" />
                <label className="flex cursor-pointer items-center gap-2 text-[13px]"><input type="checkbox" className="size-4 cursor-pointer accent-neutral-900" checked={includeVolumes} onChange={(e) => setIncludeVolumes(e.target.checked)} /> Include all volumes (qcow2 disks)</label>
                <label className="flex cursor-pointer items-center gap-2 text-[13px]"><input type="checkbox" className="size-4 cursor-pointer accent-neutral-900" checked={stripSecrets} onChange={(e) => setStripSecrets(e.target.checked)} /> Strip secrets (wizard passwords, private keys)</label>
                <label className="flex cursor-pointer items-center gap-2 text-[13px]"><input type="checkbox" className="size-4 cursor-pointer accent-neutral-900" checked={encrypt} onChange={(e) => setEncrypt(e.target.checked)} /> Encrypt with age (.key + .open pair)</label>
                <Button size="sm" className="rounded-full bg-neutral-900 text-white dark:bg-white dark:text-neutral-900" isDisabled={busy} onPress={() => void doExport()}>{busy ? "Working..." : "Export now"}</Button>
                {jobMsg ? <p className="text-[12px] text-neutral-500">{jobMsg}</p> : null}
                <p className="text-[11px] leading-relaxed text-neutral-400">Running VMs are frozen during export and other actions are blocked. They resume automatically 10 seconds after the file is written. Archives stay on the host until you delete them.</p>
              </div>

              <div className="mt-3">
                {archives.length === 0 ? (
                  <p className="text-[13px] text-neutral-500">No archives on the host yet.</p>
                ) : (
                  <ul className="divide-y divide-neutral-100 rounded-2xl border border-neutral-100 dark:divide-neutral-800 dark:border-neutral-800">
                    {archives.map((a) => (
                      <li key={a.name} className="flex items-center gap-2 px-3 py-2">
                        <span className="mono min-w-0 flex-1 truncate text-[12px]">{a.name}</span>
                        <span className="text-[11px] text-neutral-400">{fmtSize(a.size)}</span>
                        <Button size="sm" variant="secondary" className="rounded-full" onPress={() => { window.location.href = `/api/archives/${encodeURIComponent(a.name)}/download`; }}>Download</Button>
                        <Button size="sm" variant="tertiary" className="rounded-full text-red-600" onPress={async () => { await api.deleteArchive(a.name); await load(); toast("Archive deleted", "success"); }}>Delete</Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="mt-3 rounded-2xl bg-neutral-50 p-3.5 dark:bg-neutral-800/60">
                <p className="mb-2 text-[12px] font-semibold">Import .caeliaboard / .key.caeliaboard</p>
                <input ref={importFile} type="file" accept=".caeliaboard" className="block text-[12px]" aria-label="Archive file" />
                <input ref={openKeyFile} type="file" accept=".caeliaboard" className="mt-1 block text-[12px]" aria-label="Open key file (for encrypted archives)" />
                <Button size="sm" variant="secondary" className="mt-2 rounded-full" isDisabled={busy} onPress={() => void doImport()}>Import &amp; run</Button>
                <p className="mt-1 text-[11px] text-neutral-400">For encrypted archives, also attach the matching .open.caeliaboard key file.</p>
              </div>

              <h3 className="mb-2 mt-6 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Base images</h3>
              <div className="rounded-2xl bg-neutral-50 p-3.5 dark:bg-neutral-800/60">
                <input ref={imageFile} type="file" accept=".qcow2,.img,.vmdk,.iso,.raw" className="block text-[12px]" aria-label="Base image file" />
                <Button size="sm" variant="secondary" className="mt-2 rounded-full" isDisabled={busy} onPress={() => void doUploadImage()}>Upload image</Button>
                <p className="mt-1 text-[11px] leading-relaxed text-neutral-400">Stored in the host base-images folder and used read-only as the backing file for new node disks.</p>
              </div>
              <div className="mt-2">
                {images.length === 0 ? (
                  <p className="text-[13px] text-neutral-500">No base images on the host yet. Nodes will fail to start until an image is present.</p>
                ) : (
                  <ul className="divide-y divide-neutral-100 rounded-2xl border border-neutral-100 dark:divide-neutral-800 dark:border-neutral-800">
                    {images.map((im) => (
                      <li key={im.name} className="flex items-center gap-2 px-3 py-2">
                        <span className="mono min-w-0 flex-1 truncate text-[12px]">{im.name}</span>
                        <span className="text-[11px] text-neutral-400">{fmtSize(im.size)}</span>
                        <Button size="sm" variant="tertiary" className="rounded-full text-red-600" onPress={async () => {
                          try { await api.deleteBaseImage(im.name); toast("Image deleted", "success"); await load(); }
                          catch (e: any) { toast(e.message, "error"); }
                        }}>Delete</Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <h3 className="mb-2 mt-6 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Caelia folders on this host</h3>
              {storage ? (
                <div className="space-y-2 pb-4">
                  <div className="flex items-center justify-between rounded-xl bg-neutral-50 px-3 py-2 text-[13px] dark:bg-neutral-800/60">
                    <span className="text-neutral-500">Workspace database</span>
                    <span className="mono font-medium">{fmtSize(storage.database_bytes)}</span>
                  </div>
                  {(storage.folders ?? []).map((f: any) => (
                    <div key={f.name} className="rounded-xl bg-neutral-50 px-3 py-2 dark:bg-neutral-800/60">
                      <div className="flex items-center justify-between text-[13px]">
                        <span>{f.name}</span>
                        <span className="mono font-medium">{fmtSize(f.bytes)} · {f.files} files</span>
                      </div>
                      <p className="mono mt-0.5 truncate text-[11px] text-neutral-400">{f.path}</p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="pb-4 text-[13px] text-neutral-500">Loading folder summary...</p>
              )}
            </div>
          </motion.aside>
        </>
      ) : null}
    </AnimatePresence>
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
    const term = new XTerm({ fontSize: 13, fontFamily: "'Geist Mono', monospace", theme: { background: "#111111", foreground: "#e8e8e8" }, cursorBlink: true });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(ref.current);
    fit.fit();
    const wsock = new WebSocket(ttyWsUrl(uid));
    wsock.binaryType = "arraybuffer";
    wsock.onopen = () => term.write("\r\n\u001b[90m[console connected to the QEMU serial port]\u001b[0m\r\n");
    wsock.onmessage = (e) => {
      if (e.data instanceof ArrayBuffer) term.write(new Uint8Array(e.data));
      else term.write(String(e.data));
    };
    wsock.onerror = () => term.write("\r\n\u001b[31m[console websocket error]\u001b[0m\r\n");
    const disp = term.onData((d) => {
      if (wsock.readyState === WebSocket.OPEN) wsock.send(new TextEncoder().encode(d));
    });
    const ro = new ResizeObserver(() => { try { fit.fit(); } catch { /* noop */ } });
    ro.observe(ref.current);
    return () => { ro.disconnect(); disp.dispose(); wsock.close(); term.dispose(); };
  }, [uid]);

  return (
    <AnimatePresence>
      {uid ? (
        <motion.div className="fixed inset-0 z-50 flex items-center justify-center p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} role="dialog" aria-modal="true" aria-label={`Console for ${node?.name ?? ""}`}>
          <div className="absolute inset-0 bg-black/40" onClick={() => setUid(null)} />
          <motion.div initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 10, opacity: 0 }} transition={{ duration: 0.2 }} className="relative w-full max-w-[880px] rounded-3xl bg-white p-4 shadow-2xl dark:bg-neutral-900">
            <div className="mb-3 flex items-center justify-between px-1">
              <h2 className="text-[15px] font-semibold tracking-tight">Console: {node?.name ?? uid}</h2>
              <button type="button" aria-label="Close console" className="cursor-pointer rounded-full p-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-800" onClick={() => setUid(null)}>
                <Xmark className="size-4" />
              </button>
            </div>
            <div ref={ref} className="h-[440px] w-full overflow-hidden rounded-2xl bg-neutral-900 p-2" />
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
