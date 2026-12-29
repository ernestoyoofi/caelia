import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Button, Card, Checkbox, Label, ListBox, Modal, Select } from "@heroui/react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { FaCloud, FaInfinity, FaKey, FaTowerBroadcast, FaNetworkWired, FaLaptop, FaWrench } from "react-icons/fa6";
import Xmark from "@gravity-ui/icons/Xmark";
import ArrowLeft from "@gravity-ui/icons/ArrowLeft";
import ArrowRight from "@gravity-ui/icons/ArrowRight";
import { api, ttyWsUrl } from "../api";
import { useStore } from "../store";
import type { ArchiveInfo, Profile } from "../types";

const EMPTY_PROFILES: Profile[] = [];

type Category = "router" | "switch" | "compute" | "custom" | "cloud" | "expose" | "tailnet";
type CustomMode = "blank" | "manual" | "template";

const CATEGORIES: { id: Category; title: string; desc: string; Icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "router", title: "Router", desc: "Route between networks. MikroTik CHR, OpenWrt, or FRR with fixed hardware profiles.", Icon: FaTowerBroadcast },
  { id: "switch", title: "Switch", desc: "Forward frames inside one network. Managed (OpenWrt) or unmanaged Linux bridge with zero VM cost.", Icon: FaNetworkWired },
  { id: "compute", title: "Machine", desc: "A general purpose computer. Alpine Linux laptop, PC, or server for endpoints and services.", Icon: FaLaptop },
  { id: "cloud", title: "Cloud", desc: "Internet gateway for the whole workspace. NATs every wired VM out through the host. Only one per workspace.", Icon: FaCloud },
  { id: "expose", title: "Exposes", desc: "WireGuard access node: reach your routers, machines, and switches from outside. Clients are created in Config. Only one per workspace.", Icon: FaKey },
  { id: "tailnet", title: "Tailnet", desc: "Tailscale segment: join with an auth key and reach the workspace over your tailnet. Subnet is customizable; any number allowed.", Icon: FaInfinity },
  { id: "custom", title: "Custom", desc: "Blank canvas. You define the image, ports, and every QEMU option yourself.", Icon: FaWrench },
];

const inputCls = "w-full rounded-lg border border-neutral-200 px-2.5 py-2 text-[13px] outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100";

const EMPTY_IMAGES: { name: string; size: number }[] = [];

function useBaseImages(active: boolean) {
  const [images, setImages] = useState(EMPTY_IMAGES);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    api.baseImages().then((list: any) => {
      if (!cancelled && Array.isArray(list)) setImages(list);
    }).catch(() => { /* keep previous list */ });
    return () => { cancelled = true; };
  }, [active]);
  return images;
}

function BaseImageSelect({ value, onChange, defaultLabel, images }: {
  value: string;
  onChange: (v: string) => void;
  defaultLabel: string;
  images: { name: string; size: number }[];
}) {
  return (
    <div>
      <Label className="mb-1 block text-[12px] text-neutral-500">Base image (on this host)</Label>
      <Select
        className="w-full"
        aria-label="Base image"
        value={value || "__default__"}
        onChange={(v) => onChange(v === "__default__" ? "" : String(v ?? ""))}
      >
        <Select.Trigger>
          <Select.Value />
          <Select.Indicator />
        </Select.Trigger>
        <Select.Popover>
          <ListBox>
            <ListBox.Item id="__default__" textValue={defaultLabel}>
              {defaultLabel}
              <ListBox.ItemIndicator />
            </ListBox.Item>
            {images.map((im) => (
              <ListBox.Item key={im.name} id={im.name} textValue={im.name}>
                <span className="mono">{im.name}</span>
                <span className="text-neutral-400"> · {fmtSize(im.size)}</span>
                <ListBox.ItemIndicator />
              </ListBox.Item>
            ))}
          </ListBox>
        </Select.Popover>
      </Select>
      {images.length === 0 ? (
        <p className="mt-1 text-[11px] text-neutral-400">No images on the host yet. Upload one in Config &gt; Base images.</p>
      ) : null}
    </div>
  );
}

function DropBox({ label, hint, accept, onFile }: {
  label: string;
  hint?: string;
  accept?: string;
  onFile: (f: File) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [fileName, setFileName] = useState("");
  const pick = (f: File | null | undefined) => {
    if (!f) return;
    setFileName(f.name);
    onFile(f);
  };
  return (
    <div>
      <button
        type="button"
        aria-label={label}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); pick(e.dataTransfer.files?.[0]); }}
        className={`flex w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed px-4 py-5 text-center transition ${
          dragOver
            ? "border-neutral-900 bg-neutral-100 dark:border-neutral-100 dark:bg-neutral-800"
            : "border-neutral-300 hover:border-neutral-400 dark:border-neutral-700 dark:hover:border-neutral-500"
        }`}
      >
        <span className="text-[13px] font-medium">{fileName || label}</span>
        <span className="text-[11px] text-neutral-400">{hint ?? "Drop a file here or click to browse"}</span>
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="hidden"
        aria-label={label}
        onChange={(e) => pick(e.target.files?.[0])}
      />
    </div>
  );
}


function AnimatedHeight({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [h, setH] = useState<number | undefined>(undefined);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setH(el.offsetHeight);
    const ro = new ResizeObserver(() => setH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <motion.div animate={{ height: h }} transition={{ duration: 0.28, ease: [0.4, 0, 0.2, 1] }} style={{ overflow: "hidden" }}>
      <div ref={ref}>{children}</div>
    </motion.div>
  );
}

const stepVariants = {
  enter: (d: number) => ({ x: d > 0 ? 44 : -44, opacity: 0 }),
  center: { x: 0, opacity: 1 },
  exit: (d: number) => ({ x: d > 0 ? -44 : 44, opacity: 0 }),
};


export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  run: () => Promise<void> | void;
}

// Shared HeroUI confirmation dialog for destructive or hardware-changing
// actions (delete node/group/file, base image change, QEMU options,
// CPU/RAM upgrade, logout). Every caller gets the same warning widget.
export function ConfirmModal({ request, onClose }: { request: ConfirmRequest | null; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!request) return;
    setBusy(true);
    try { await request.run(); onClose(); } catch { /* caller already toasted */ } finally { setBusy(false); }
  };
  return (
    <Modal>
      <Modal.Backdrop isOpen={request !== null} onOpenChange={(v) => { if (!v) onClose(); }}>
        <Modal.Container>
          <Modal.Dialog className="sm:max-w-[420px]">
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>{request?.title ?? ""}</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <p className="text-[13px] leading-relaxed text-neutral-600 dark:text-neutral-300">{request?.message}</p>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="secondary" slot="close" isDisabled={busy}>Cancel</Button>
              <Button variant={request?.danger === false ? "primary" : "danger"} isDisabled={busy} onPress={() => void run()}>
                {busy ? "Working..." : request?.confirmLabel ?? "Delete"}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

export function CreateNodeModal({ onChanged }: { onChanged: () => Promise<void> }) {
  const open = useStore((s) => s.createOpen);
  const setOpen = useStore((s) => s.setCreateOpen);
  const profiles = useStore((s) => s.workspace?.profiles ?? EMPTY_PROFILES);
  const wsNodes = useStore((s) => s.workspace?.nodes);
  const wsHost = useStore((s) => s.workspace?.host);
  const toast = useStore((s) => s.toast);
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState(1);
  const [category, setCategory] = useState<Category>("compute");
  const [profileId, setProfileId] = useState("");
  const [customMode, setCustomMode] = useState<CustomMode>("blank");
  const [templateId, setTemplateId] = useState("");
  const [name, setName] = useState("");
  const [image, setImage] = useState("");
  const [customOpts, setCustomOpts] = useState("");
  const [machine, setMachine] = useState("");
  const [firmware, setFirmware] = useState("");
  const [powerOn, setPowerOn] = useState(false);
  const [useWizard, setUseWizard] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [busy, setBusy] = useState(false);
  const [wizUser, setWizUser] = useState("");
  const [wizPass, setWizPass] = useState("");
  const [wizDnsInt, setWizDnsInt] = useState("");
  const [wizDnsSrv, setWizDnsSrv] = useState("");
  const [wizAddr, setWizAddr] = useState("");
  const [wizMode, setWizMode] = useState("static");
  const [macPrefix, setMacPrefix] = useState("");
  const [portCount, setPortCount] = useState("0");
  const [portKind, setPortKind] = useState("ethernet");
  const [secureBoot, setSecureBoot] = useState(false);
  const [ciEnabled, setCiEnabled] = useState(false);
  const [ciUser, setCiUser] = useState("");
  const [ciPass, setCiPass] = useState("");
  const [ciDnsInt, setCiDnsInt] = useState("");
  const [ciDnsSrv, setCiDnsSrv] = useState("");
  const [ciIps, setCiIps] = useState<Record<string, string>>({});
  const [ciModes, setCiModes] = useState<Record<string, string>>({});
  const [subnetInput, setSubnetInput] = useState("");
  const [authKeyInput, setAuthKeyInput] = useState("");
  const [tailnetStatus, setTailnetStatus] = useState<any>(null);
  const baseImages = useBaseImages(open);

  const resetSummary = () => {
    setName(""); setImage(""); setCustomOpts(""); setMachine(""); setFirmware("");
    setMacPrefix(""); setPortCount("0"); setPortKind("ethernet"); setSecureBoot(false); setCiEnabled(false); setCiUser(""); setCiPass(""); setCiDnsInt(""); setCiDnsSrv(""); setCiIps({}); setCiModes({}); setSubnetInput(""); setAuthKeyInput(""); setPowerOn(false); setUseWizard(false);
    setWizUser(""); setWizPass(""); setWizDnsInt(""); setWizDnsSrv(""); setWizAddr(""); setWizMode("static");
    setConfirmReset(false);
  };

  useEffect(() => {
    if (open) {
      api.tailnetStatus().then((s) => setTailnetStatus(s)).catch(() => setTailnetStatus(null));
      setStep(0);
      setCategory("compute");
      setProfileId("");
      setCustomMode("blank");
      setTemplateId("");
      resetSummary();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const profile = profiles.find((p) => p.id === profileId);
  const template = profiles.find((p) => p.id === templateId);
  const isCustom = category === "custom";
  const summaryProfile = isCustom ? (customMode === "template" ? template : undefined) : profile;
  const effectiveMachine = machine || summaryProfile?.machine || "pc";
  const effectiveFirmware = firmware || summaryProfile?.firmware || "bios";
  const summaryDirty = !!(name || image || customOpts || powerOn || useWizard || machine || firmware || wizUser || wizAddr);

  const back = () => {
    if (step === 0) { setOpen(false); return; }
    if (step === 1) {
      // reset the previous option (profile / custom mode choice)
      setProfileId(""); setTemplateId(""); setCustomMode("blank");
      setDirection(-1);
      setStep(0);
      return;
    }
    // summary step: warn before discarding the configuration
    if (summaryDirty && !confirmReset) { setConfirmReset(true); return; }
    resetSummary();
    setDirection(-1);
    setStep(1);
  };

  const previewPorts: { port_id: string; ui_label: string; guest_iface: string }[] = (() => {
    if (!isCustom) return (profile?.ports ?? []).map((p, i) => ({ port_id: `p${i}`, ui_label: p.ui_label, guest_iface: p.guest_iface }));
    if (customMode === "template") return (template?.ports ?? []).map((p, i) => ({ port_id: `p${i}`, ui_label: p.ui_label, guest_iface: p.guest_iface }));
    const count = parseInt(portCount, 10) || 0;
    return Array.from({ length: count }, (_, i) => ({
      port_id: `p${i}`,
      ui_label: portKind === "ethernet" ? `ethernet ${i + 1}` : portKind === "combo" ? `combo${i + 1}` : `sfp${i + 1}`,
      guest_iface: portKind === "ethernet" ? `eth${i}` : `ether${i + 1}`,
    }));
  })();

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
      if (machine && machine !== summaryProfile?.machine) body.machine = machine;
      if (firmware && firmware !== summaryProfile?.firmware) body.firmware = firmware;
      if (name) body.name = name;
      if (macPrefix.trim()) body.mac_prefix = macPrefix.trim();
      if (isCustom && (parseInt(portCount, 10) || 0) > 0 && customMode !== "template") {
        body.port_count = parseInt(portCount, 10) || 0;
        body.port_kind = portKind;
      }
      if (effectiveFirmware === "uefi") body.secure_boot = secureBoot;
      if (category === "cloud" || category === "expose" || category === "tailnet") {
        if (subnetInput.trim()) body.subnet = subnetInput.trim();
        if (category === "tailnet" && authKeyInput.trim()) body.auth_key = authKeyInput.trim();
      }
      if (category === "compute" && !isCustom && useWizard) {
        body.wizard = {
          username: wizUser,
          password: wizPass,
          dns_internal: wizDnsInt,
          dns_server: wizDnsSrv,
          ports: [{ port_id: "p0", guest_iface: profile?.ports[0]?.guest_iface ?? "eth0", mode: wizMode, address: wizAddr }],
        };
      }
      const created = await api.createNode(body);
      toast("Node created", "success");
      if (ciEnabled && created?.uid) {
        try {
          await api.saveCloudInit(created.uid, {
            username: ciUser, password: ciPass, dns_internal: ciDnsInt, dns_server: ciDnsSrv,
            ports: previewPorts.map((p) => ({ port_id: p.port_id, address: ciIps[p.port_id] ?? "", mode: ciModes[p.port_id] || "dhcp" })),
          });
          toast("Cloud-init drive attached", "success");
        } catch (e: any) { toast(`Cloud-init failed: ${e.message}`, "error"); }
      }
      setOpen(false);
      if (powerOn && created?.uid) {
        try { await api.power(created.uid, "start"); } catch (e: any) { toast(`Power on failed: ${e.message}`, "error"); }
      }
      await onChanged();
    } catch (e: any) {
      toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const pickCategory = (id: Category) => {
    setCategory(id);
    resetSummary();
    const segDefaults: Partial<Record<Category, [string, string]>> = {
      cloud: ["cloud-nat-gateway", "10.0.0.0/22"],
      expose: ["exposes-wg", "10.0.6.0/24"],
      tailnet: ["tailnet-segment", "10.0.7.0/24"],
    };
    if (segDefaults[id]) {
      const [pid, subnet] = segDefaults[id]!;
      setProfileId(pid);
      setSubnetInput(subnet);
    } else if (id !== "custom") {
      const f = profiles.find((p) => p.type === id);
      setProfileId(f?.id ?? "");
    } else {
      setProfileId("");
      setCustomMode("blank");
    }
    setDirection(1);
    setStep(1);
  };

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
            <div className="flex items-center gap-3 px-5 pt-5">
              <motion.div
                animate={{ width: step > 0 ? 36 : 0, opacity: step > 0 ? 1 : 0 }}
                transition={{ duration: 0.25, ease: "easeOut" }}
                className="shrink-0 overflow-hidden"
              >
                <button
                  type="button"
                  aria-label="Back"
                  aria-hidden={step === 0}
                  tabIndex={step > 0 ? 0 : -1}
                  disabled={step === 0}
                  className="flex size-9 cursor-pointer items-center justify-center rounded-full border border-neutral-200 bg-white transition hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-900 dark:hover:bg-neutral-800"
                  onClick={back}
                >
                  <ArrowLeft className="size-4" />
                </button>
              </motion.div>
              <motion.div layout transition={{ layout: { duration: 0.25, ease: "easeOut" } }} className="min-w-0 flex-1">
                <h2 className="text-[17px] font-semibold tracking-tight">New Node</h2>
                <p className="text-[12px] text-neutral-400">Step {step + 1} of 3</p>
              </motion.div>
              <button type="button" aria-label="Close" className="cursor-pointer rounded-full p-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-800" onClick={() => setOpen(false)}>
                <Xmark className="size-4" />
              </button>
            </div>

            <div className="px-5 pb-6 pt-3">
              <AnimatedHeight>
              <AnimatePresence mode="wait" initial={false} custom={direction}>
                {step === 0 ? (
                  <motion.div key="cat" custom={direction} variants={stepVariants} initial="enter" animate="center" exit="exit" transition={{ duration: 0.24, ease: [0.4, 0, 0.2, 1] }}>
                    <p className="mb-1 text-[15px] font-medium">Which do you want to create?</p>
                    <p className="mb-3 text-[12px] text-neutral-400">Pick one. You can go back at any time.</p>
                    <div className="space-y-2">
                      {CATEGORIES.filter(({ id }) =>
                        !(id === "cloud" && wsNodes?.some((n) => n.subtype === "cloud")) &&
                        !(id === "expose" && wsNodes?.some((n) => n.subtype === "expose")),
                      ).map(({ id, title, desc, Icon }) => (
                        <button key={id} type="button" onClick={() => pickCategory(id)} className="block w-full cursor-pointer text-left">
                          <Card variant={category === id ? "secondary" : "default"} className="w-full shadow-none border border-neutral-200 transition hover:border-neutral-400 dark:border-neutral-700">
                            <div className="flex items-center gap-3.5">
                              <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-neutral-900 text-white dark:bg-white dark:text-neutral-900">
                                <Icon className="size-5" />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block text-[14px] font-semibold">{title}</span>
                                <span className="block text-[12px] leading-snug text-neutral-500">{desc}</span>
                              </span>
                              <span className="text-right text-[11px] text-neutral-400">
                                {id === "custom" ? "free config" : `${profiles.filter((p) => p.type === id).length} types`}
                                <ArrowRight className="ml-auto mt-1 size-4" />
                              </span>
                            </div>
                          </Card>
                        </button>
                      ))}
                    </div>
                  </motion.div>
                ) : step === 1 && (category === "cloud" || category === "expose" || category === "tailnet") ? (
                  <motion.div key="seg" custom={direction} variants={stepVariants} initial="enter" animate="center" exit="exit" transition={{ duration: 0.24, ease: [0.4, 0, 0.2, 1] }}>
                    <p className="mb-1 text-[15px] font-medium">{category === "cloud" ? "Cloud gateway setup" : category === "expose" ? "Exposes setup" : "Tailnet setup"}</p>
                    <p className="mb-3 text-[12px] leading-relaxed text-neutral-400">
                      {category === "cloud"
                        ? "One shared segment for the whole workspace. Wired VMs can reach the internet through the host NAT. Only one Cloud node is allowed."
                        : category === "expose"
                          ? "WireGuard access point. Clients created in Config reach this segment (default 10.0.6.0/24, gateway 10.0.6.1) only. Only one Exposes node is allowed."
                          : "Connects this segment to your Tailscale network. The subnet will be advertised as a route; approve it in the Tailscale admin console. Any number of Tailnet nodes is allowed, and internet access still works through the host."}
                    </p>
                    <div className="space-y-2">
                      <label className="block">
                        <span className="mb-1 block text-[12px] text-neutral-500">Interface IP / gateway (address/prefix)</span>
                        <input className={`${inputCls} mono`} value={subnetInput} onChange={(e) => setSubnetInput(e.target.value)} placeholder={category === "cloud" ? "10.0.0.1/22" : category === "expose" ? "10.0.6.1/24" : "10.0.7.1/24"} aria-label="Interface IP" />
                      </label>
                      {category === "tailnet" ? (
                        <label className="block">
                          <span className="mb-1 block text-[12px] text-neutral-500">Tailscale auth key</span>
                          <input className={`${inputCls} mono`} type="password" value={authKeyInput} onChange={(e) => setAuthKeyInput(e.target.value)} placeholder="tskey-auth-..." aria-label="Tailscale auth key" />
                          <span className="mt-1 block text-[11px] text-neutral-400">Stored on the server and used only for `tailscale up` on this host. Create reusable keys in the Tailscale admin console.</span>
                        </label>
                      ) : null}
                      <Button size="sm" className="rounded-full bg-neutral-900 text-white dark:bg-white dark:text-neutral-900" onPress={() => { setDirection(1); setStep(2); }}>Review configuration</Button>
                    </div>
                  </motion.div>
                ) : step === 1 && !isCustom ? (
                  <motion.div key="prof" custom={direction} variants={stepVariants} initial="enter" animate="center" exit="exit" transition={{ duration: 0.24, ease: [0.4, 0, 0.2, 1] }}>
                    <p className="mb-1 text-[15px] font-medium">Choose the hardware type</p>
                    <p className="mb-3 text-[12px] text-neutral-400">Ports, firmware, and machine follow the real device. Locked profiles cannot gain ports later.</p>
                    <div className="space-y-2">
                      {profiles.filter((p) => p.type === category).map((p) => (
                        <button key={p.id} type="button" onClick={() => { setProfileId(p.id); resetSummary(); setDirection(1); setStep(2); }} className="block w-full cursor-pointer text-left">
                          <Card variant={profileId === p.id ? "secondary" : "default"} className="w-full shadow-none border border-neutral-200 transition hover:border-neutral-400 dark:border-neutral-700">
                            <div className="flex items-center justify-between gap-3">
                              <span className="min-w-0">
                                <span className="block text-[14px] font-semibold">{p.label}</span>
                                <span className="block text-[12px] text-neutral-500">
                                  {p.ports.length} port{p.ports.length === 1 ? "" : "s"}: {p.ports.map((x) => x.ui_label).join(", ") || "-"}
                                </span>
                              </span>
                              <span className="shrink-0 text-right text-[12px] text-neutral-500">
                                {p.cpu ? `${p.cpu} vCPU · ${p.ram_mb} MB` : "passive · 0 MB"}
                                <span className="block">{p.firmware} · {p.machine}{p.locked ? " · locked" : ""}</span>
                              </span>
                            </div>
                          </Card>
                        </button>
                      ))}
                      {profiles.filter((p) => p.type === category).length === 0 ? (
                        <p className="text-[13px] text-neutral-500">No profiles loaded. Wait for the workspace to finish loading, then try again.</p>
                      ) : null}
                    </div>
                  </motion.div>
                ) : step === 1 && isCustom ? (
                  <motion.div key="cust" custom={direction} variants={stepVariants} initial="enter" animate="center" exit="exit" transition={{ duration: 0.24, ease: [0.4, 0, 0.2, 1] }}>
                    <p className="mb-1 text-[15px] font-medium">How should the custom node start?</p>
                    <p className="mb-3 text-[12px] text-neutral-400">Custom nodes are not hardware-locked. Ethernet is yours to define.</p>
                    <div className="space-y-2">
                      {([
                        ["blank", "Blank config", "Start empty: no image and no ports. Deletes anything a template would add."],
                        ["manual", "Set my own config", "Type your own base image and QEMU options, including manual ethernet."],
                        ["template", "Use a template config", "Start from a hardware profile, then adjust freely."],
                      ] as [CustomMode, string, string][]).map(([mode, title, desc]) => (
                        <div key={mode}>
                          <button
                            type="button"
                            onClick={() => { setCustomMode(mode); if (mode === "blank") { setDirection(1); setStep(2); } }}
                            className="block w-full cursor-pointer text-left"
                          >
                            <Card variant={customMode === mode ? "secondary" : "default"} className="w-full shadow-none border border-neutral-200 transition hover:border-neutral-400 dark:border-neutral-700">
                              <span className="block text-[14px] font-semibold">{title}</span>
                              <span className="block text-[12px] text-neutral-500">{desc}</span>
                            </Card>
                          </button>
                          {customMode === mode && mode === "manual" ? (
                            <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className="space-y-2 overflow-hidden px-1 pt-2">
                              <BaseImageSelect value={image} onChange={setImage} defaultLabel="No image (blank disk)" images={baseImages} />
                              <textarea className={`${inputCls} mono`} rows={3} value={customOpts} onChange={(e) => setCustomOpts(e.target.value)} placeholder="-netdev user,id=n0 -device virtio-net-pci,netdev=n0" aria-label="Custom QEMU options" />
                              <Button size="sm" className="rounded-full" onPress={() => { setDirection(1); setStep(2); }}>Review configuration</Button>
                            </motion.div>
                          ) : null}
                          {customMode === mode && mode === "template" ? (
                            <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className="space-y-2 overflow-hidden px-1 pt-2">
                              <Select
                                className="w-full"
                                aria-label="Template profile"
                                placeholder="Select a template profile..."
                                value={templateId || null}
                                onChange={(v) => setTemplateId(String(v ?? ""))}
                              >
                                <Select.Trigger>
                                  <Select.Value />
                                  <Select.Indicator />
                                </Select.Trigger>
                                <Select.Popover>
                                  <ListBox>
                                    {profiles.filter((p) => p.type !== "custom").map((p) => (
                                      <ListBox.Item key={p.id} id={p.id} textValue={`${p.label} (${p.type})`}>
                                        {p.label} <span className="text-neutral-400">({p.type})</span>
                                        <ListBox.ItemIndicator />
                                      </ListBox.Item>
                                    ))}
                    <div className="mt-3 grid grid-cols-2 gap-2 rounded-2xl bg-neutral-50 p-3 dark:bg-neutral-800/60">
                      <label className="block">
                        <span className="mb-1 block text-[12px] text-neutral-500">MAC prefix (optional)</span>
                        <input className={`${inputCls} mono`} value={macPrefix} onChange={(e) => setMacPrefix(e.target.value)} placeholder="52:54:00" aria-label="MAC prefix" />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[12px] text-neutral-500">Port count</span>
                        <input className={inputCls} type="number" min={0} max={16} value={portCount} onChange={(e) => setPortCount(e.target.value)} aria-label="Port count" />
                      </label>
                      <div className="col-span-2">
                        <Label className="mb-1 block text-[12px] text-neutral-500">Port type (for generated ports)</Label>
                        <Select className="w-full" aria-label="Port type" value={portKind} onChange={(v) => setPortKind(String(v ?? "ethernet"))}>
                          <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
                          <Select.Popover><ListBox>
                            <ListBox.Item id="ethernet" textValue="Ethernet (copper)">Ethernet (copper)<ListBox.ItemIndicator /></ListBox.Item>
                            <ListBox.Item id="sfp" textValue="SFP (fiber 1G)">SFP (fiber 1G)<ListBox.ItemIndicator /></ListBox.Item>
                            <ListBox.Item id="sfp+" textValue="SFP+ (fiber 10G)">SFP+ (fiber 10G)<ListBox.ItemIndicator /></ListBox.Item>
                            <ListBox.Item id="combo" textValue="Combo (copper/SFP)">Combo (copper/SFP)<ListBox.ItemIndicator /></ListBox.Item>
                          </ListBox></Select.Popover>
                        </Select>
                      </div>
                    </div>
                                  </ListBox>
                                </Select.Popover>
                              </Select>
                              <textarea className={`${inputCls} mono`} rows={2} value={customOpts} onChange={(e) => setCustomOpts(e.target.value)} placeholder="Extra QEMU options on top of the template (optional)" aria-label="Extra QEMU options" />
                              <Button size="sm" className="rounded-full" isDisabled={!templateId} onPress={() => { setDirection(1); setStep(2); }}>Review configuration</Button>
                            </motion.div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </motion.div>
                ) : (
                  <motion.div key="sum" custom={direction} variants={stepVariants} initial="enter" animate="center" exit="exit" transition={{ duration: 0.24, ease: [0.4, 0, 0.2, 1] }}>
                    <p className="mb-3 text-[15px] font-medium">Review before creating</p>

                    {confirmReset ? (
                      <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} className="mb-3 rounded-2xl bg-amber-50 p-3.5 dark:bg-amber-950/40" role="alert">
                        <p className="text-[13px] text-amber-900 dark:text-amber-100">Going back resets this configuration. Your name, wizard, image, and option edits on this page will be lost.</p>
                        <div className="mt-2 flex gap-2">
                          <Button size="sm" variant="danger" className="rounded-full" onPress={() => { resetSummary(); setDirection(-1); setStep(1); }}>Reset and go back</Button>
                          <Button size="sm" variant="secondary" className="rounded-full" onPress={() => setConfirmReset(false)}>Keep editing</Button>
                        </div>
                      </motion.div>
                    ) : null}

                    <Card variant="secondary" className="w-full shadow-none border border-neutral-200 dark:border-neutral-700">
                      <Card.Header className="pb-1">
                        <Card.Title className="text-[13px]">Hardware</Card.Title>
                      </Card.Header>
                      <Card.Content>
                        <div className="space-y-1 text-[13px]">
                          <SumRow k="Category" v={isCustom ? `Custom (${customMode})` : category} />
                          <SumRow k="Hardware" v={summaryProfile ? summaryProfile.label : isCustom ? "Custom Node" : "-"} />
                          {summaryProfile ? <SumRow k="Ports" v={summaryProfile.ports.map((p) => p.ui_label).join(", ") || "none (manual)"} /> : null}
                          {summaryProfile?.locked ? <SumRow k="Hardware lock" v="Locked to this profile. To change ports, create a new node." /> : null}
                      {summaryProfile && wsHost && (summaryProfile.cpu > (wsHost.cpu_count || 0) || summaryProfile.ram_mb > (wsHost.ram_mb || 0)) ? (
                        <p className="rounded-lg bg-amber-50 px-3 py-2 text-[12px] text-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
                          This profile exceeds the host capacity ({wsHost.cpu_count} vCPU / {wsHost.ram_mb ? Math.round(wsHost.ram_mb) : "?"} MB). The node can be created, but at start it will be adjusted down to fit the host.
                        </p>
                      ) : null}
                        </div>
                        {summaryProfile ? (
                          <div className="mt-3 space-y-1 text-[13px]">
                            <SumRow k="Machine type" v={`${summaryProfile.machine}${summaryProfile.machine === "pc" ? " (i440FX)" : ""}`} />
                            <SumRow k="Firmware" v={summaryProfile.firmware} />
                            <SumRow k="NIC model" v={summaryProfile.nic_model || "-"} />
                            <SumRow k="CPU / RAM" v={`${summaryProfile.cpu} vCPU · ${summaryProfile.ram_mb} MB`} />
                          </div>
                        ) : (
                          <>
                            <div className="mt-3 grid grid-cols-2 gap-2">
                              <div>
                                <Label className="mb-1 block text-[12px] text-neutral-500">Machine type</Label>
                                <Select className="w-full" aria-label="Machine type" value={effectiveMachine} onChange={(v) => setMachine(String(v ?? "pc"))}>
                                  <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
                                  <Select.Popover><ListBox>
                                    <ListBox.Item id="pc" textValue="pc (i440FX)">pc (i440FX)<ListBox.ItemIndicator /></ListBox.Item>
                                    <ListBox.Item id="q35" textValue="q35">q35<ListBox.ItemIndicator /></ListBox.Item>
                                  </ListBox></Select.Popover>
                                </Select>
                              </div>
                              <div>
                                <Label className="mb-1 block text-[12px] text-neutral-500">Firmware</Label>
                                <Select className="w-full" aria-label="Firmware" value={effectiveFirmware} onChange={(v) => setFirmware(String(v ?? "bios"))}>
                                  <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
                                  <Select.Popover><ListBox>
                                    <ListBox.Item id="bios" textValue="BIOS">BIOS<ListBox.ItemIndicator /></ListBox.Item>
                                    <ListBox.Item id="uefi" textValue="UEFI">UEFI<ListBox.ItemIndicator /></ListBox.Item>
                                  </ListBox></Select.Popover>
                                </Select>
                              </div>
                            </div>
                            <p className="mt-1.5 text-[11px] text-neutral-400">Custom nodes define their own machine. Template hardware keeps its real machine and firmware.</p>
                          </>
                        )}
                      </Card.Content>
                    </Card>

                    <Card variant="default" className="mt-2.5 w-full shadow-none border border-neutral-200 dark:border-neutral-700">
                      <Card.Header className="pb-1">
                        <Card.Title className="text-[13px]">Options</Card.Title>
                      </Card.Header>
                      <Card.Content>
                        <div className="space-y-3">
                          <label className="block">
                            <span className="mb-1 block text-[12px] text-neutral-500">Node name (optional)</span>
                            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Auto: <Profile> - Node<N>" />
                          </label>
                          {(category === "cloud" || category === "expose" || category === "tailnet") ? (
                            <div className="space-y-1 text-[13px]">
                              <SumRow k="Segment interface" v={subnetInput || (category === "cloud" ? "10.0.0.1/22" : category === "expose" ? "10.0.6.1/24" : "10.0.7.1/24")} />
                              <SumRow k="Ports" v={`${summaryProfile?.ports?.length ?? 0} segment ports`} />
                              {category === "cloud" ? <SumRow k="NAT" v="Masquerade to host internet" /> : null}
                              {category === "expose" ? <SumRow k="WireGuard" v="UDP 4571 · clients in Config" /> : null}
                              {category === "tailnet" ? (
                                tailnetStatus?.logged_in ? (
                                  <>
                                    <SumRow k="Tailnet IP" v={tailnetStatus.ip ?? "-"} />
                                    <SumRow k="Tailnet host" v={tailnetStatus.hostname ?? "-"} />
                                    <SumRow k="Account" v={tailnetStatus.account ?? "-"} />
                                  </>
                                ) : (
                                  <SumRow k="Tailscale" v={tailnetStatus?.installed ? "Not logged in (auth key will be used at creation)" : "Not installed on host"} />
                                )
                              ) : null}
                            </div>
                          ) : (
                            <BaseImageSelect
                              value={image}
                              onChange={setImage}
                              defaultLabel={summaryProfile?.image ? `Template default (${summaryProfile.image})` : "None (no image)"}
                              images={baseImages}
                            />
                          )}
                          <label className="block">
                            <span className="mb-1 block text-[12px] text-neutral-500">Extra QEMU options (optional{isCustom ? ", free" : ", ethernet managed by Caelia"})</span>
                            <textarea className={`${inputCls} mono`} rows={2} value={customOpts} onChange={(e) => setCustomOpts(e.target.value)} placeholder="-cpu host" />
                          </label>
                          {effectiveFirmware === "uefi" ? (
                            <Checkbox isSelected={secureBoot} onChange={setSecureBoot}>
                              <Checkbox.Content>
                                <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
                                Secure Boot (OVMF secboot firmware)
                              </Checkbox.Content>
                            </Checkbox>
                          ) : null}
                          {!(category === "switch" && !isCustom && profile?.subtype === "unmanaged") && !(profile?.type === "passive") ? (
                            <div>
                              <Checkbox isSelected={ciEnabled} onChange={setCiEnabled}>
                                <Checkbox.Content>
                                  <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
                                  Attach cloud-init drive
                                </Checkbox.Content>
                              </Checkbox>
                              {ciEnabled ? (
                                <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className="mt-2 space-y-2 overflow-hidden">
                                  <div className="grid grid-cols-2 gap-2">
                                    <input className={inputCls} value={ciUser} onChange={(e) => setCiUser(e.target.value)} placeholder="Username" aria-label="Cloud-init username" />
                                    <input className={inputCls} type="password" value={ciPass} onChange={(e) => setCiPass(e.target.value)} placeholder="Password" aria-label="Cloud-init password" />
                                    <input className={inputCls} value={ciDnsInt} onChange={(e) => setCiDnsInt(e.target.value)} placeholder="Internal DNS (lab.local)" aria-label="Cloud-init internal DNS" />
                                    <input className={inputCls} value={ciDnsSrv} onChange={(e) => setCiDnsSrv(e.target.value)} placeholder="DNS server (1.1.1.1)" aria-label="Cloud-init DNS server" />
                                  </div>
                                  {previewPorts.map((p) => (
                                    <div key={p.port_id} className="rounded-lg bg-white/70 px-3 py-2 dark:bg-neutral-900/50">
                                      <p className="text-[11px] text-neutral-500"><span className="font-semibold text-neutral-700 dark:text-neutral-200">{p.ui_label}</span>{" "}<span className="mono">{p.guest_iface}</span></p>
                                      <div className="mt-1.5 flex gap-2">
                                        <input className="min-w-0 flex-1 rounded-lg border border-neutral-200 px-2 py-1.5 text-[12px] dark:border-neutral-700 dark:bg-neutral-800" value={ciIps[p.port_id] ?? ""} onChange={(e) => setCiIps((m) => ({ ...m, [p.port_id]: e.target.value }))} placeholder="192.168.1.1/24" aria-label={`IP for ${p.ui_label}`} />
                                        <Select className="w-[110px] shrink-0" aria-label={`Mode for ${p.ui_label}`} value={ciModes[p.port_id] || "dhcp"} onChange={(v) => setCiModes((m) => ({ ...m, [p.port_id]: String(v ?? "dhcp") }))}>
                                          <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
                                          <Select.Popover><ListBox>
                                            <ListBox.Item id="dhcp" textValue="DHCP">DHCP<ListBox.ItemIndicator /></ListBox.Item>
                                            <ListBox.Item id="static" textValue="Static">Static<ListBox.ItemIndicator /></ListBox.Item>
                                          </ListBox></Select.Popover>
                                        </Select>
                                      </div>
                                    </div>
                                  ))}
                                </motion.div>
                              ) : null}
                            </div>
                          ) : null}
                          <Checkbox isSelected={powerOn} onChange={setPowerOn}>
                            <Checkbox.Content>
                              <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
                              Power on right after creation
                            </Checkbox.Content>
                          </Checkbox>
                          {category === "compute" && !isCustom ? (
                            <div>
                              <Checkbox isSelected={useWizard} onChange={setUseWizard}>
                                <Checkbox.Content>
                                  <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
                                  Use Machine Wizard (mini cloud-init)
                                </Checkbox.Content>
                              </Checkbox>
                              {useWizard ? (
                                <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className="mt-2 grid grid-cols-2 gap-2 overflow-hidden">
                                  <input className={inputCls} value={wizUser} onChange={(e) => setWizUser(e.target.value)} placeholder="Username" aria-label="Wizard username" />
                                  <input className={inputCls} type="password" value={wizPass} onChange={(e) => setWizPass(e.target.value)} placeholder="Password" aria-label="Wizard password" />
                                  <input className={inputCls} value={wizDnsInt} onChange={(e) => setWizDnsInt(e.target.value)} placeholder="Internal DNS (lab.local)" aria-label="Internal DNS" />
                                  <input className={inputCls} value={wizDnsSrv} onChange={(e) => setWizDnsSrv(e.target.value)} placeholder="DNS server (1.1.1.1)" aria-label="DNS server" />
                                  <Select className="w-full" aria-label="IP mode" value={wizMode} onChange={(v) => setWizMode(String(v ?? "static"))}>
                                    <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
                                    <Select.Popover><ListBox>
                                      <ListBox.Item id="static" textValue="Static IP">Static IP<ListBox.ItemIndicator /></ListBox.Item>
                                      <ListBox.Item id="dhcp" textValue="DHCP">DHCP<ListBox.ItemIndicator /></ListBox.Item>
                                    </ListBox></Select.Popover>
                                  </Select>
                                  <input className={inputCls} value={wizAddr} onChange={(e) => setWizAddr(e.target.value)} placeholder="192.168.1.1/24" aria-label="Static address" />
                                </motion.div>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      </Card.Content>
                    </Card>

                    <div className="mt-4 flex justify-end">
                      <Button size="sm" className="rounded-full bg-neutral-900 text-white dark:bg-white dark:text-neutral-900" isDisabled={busy || (!isCustom && !profileId) || (isCustom && customMode === "template" && !templateId)} onPress={() => void submit()}>
                        {busy ? "Creating..." : "Create node"}
                      </Button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
              </AnimatedHeight>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

function SumRow({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between rounded-lg bg-white/60 px-3 py-1.5 dark:bg-neutral-900/40">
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
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [wgEndpoint, setWgEndpoint] = useState("");
  const [wgPort, setWgPort] = useState(4571);
  const [wgClients, setWgClients] = useState<{ name: string; public_key: string; ip: string }[]>([]);
  const [wgName, setWgName] = useState("");
  const [wgConfigOut, setWgConfigOut] = useState("");
  const [importFile, setImportFile] = useState<File | null>(null);
  const [openKeyFile, setOpenKeyFile] = useState<File | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);

  const load = async () => {
    try { setArchives((await api.archives()) as ArchiveInfo[]); } catch { /* keep */ }
    try {
      const ep = await api.wgEndpoint();
      if (ep) { setWgEndpoint(ep.endpoint ?? ""); setWgPort(ep.port ?? 4571); }
      setWgClients(await api.wgClients());
    } catch { /* keep */ }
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
    const f = importFile;
    if (!f) { toast("Select a .caeliaboard file first", "error"); return; }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", f);
      const kf = openKeyFile;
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
    const f = imageFile;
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
      setImageFile(null);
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
                <Checkbox isSelected={includeVolumes} onChange={setIncludeVolumes}>
                  <Checkbox.Content>
                    <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
                    Include all volumes (qcow2 disks)
                  </Checkbox.Content>
                </Checkbox>
                <Checkbox isSelected={stripSecrets} onChange={setStripSecrets}>
                  <Checkbox.Content>
                    <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
                    Strip secrets (wizard passwords, private keys)
                  </Checkbox.Content>
                </Checkbox>
                <Checkbox isSelected={encrypt} onChange={setEncrypt}>
                  <Checkbox.Content>
                    <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
                    Encrypt with age (.key + .open pair)
                  </Checkbox.Content>
                </Checkbox>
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
                        <Button size="sm" variant="tertiary" className="rounded-full text-red-600" onPress={() => setConfirmReq({
                            title: "Delete archive?",
                            message: `The archive ${a.name} on this host will be permanently deleted.`,
                            run: async () => { await api.deleteArchive(a.name); await load(); toast("Archive deleted", "success"); },
                          })}>Delete</Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="mt-3 rounded-2xl bg-neutral-50 p-3.5 dark:bg-neutral-800/60">
                <p className="mb-2 text-[12px] font-semibold">Import .caeliaboard / .key.caeliaboard</p>
                <div className="space-y-2">
                  <DropBox label="Drop archive here or click to browse" accept=".caeliaboard" onFile={setImportFile} />
                  <DropBox label="Open key file (encrypted archives only)" accept=".caeliaboard" onFile={setOpenKeyFile} />
                </div>
                <Button size="sm" variant="secondary" className="mt-2 rounded-full" isDisabled={busy} onPress={() => void doImport()}>Import &amp; run</Button>
                <p className="mt-1 text-[11px] text-neutral-400">For encrypted archives, also attach the matching .open.caeliaboard key file.</p>
              </div>

              <h3 className="mb-2 mt-6 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Base images</h3>
              <div className="rounded-2xl bg-neutral-50 p-3.5 dark:bg-neutral-800/60">
                <DropBox label="Drop base image here or click to browse" hint=".qcow2, .img, .vmdk, .iso or .raw" accept=".qcow2,.img,.vmdk,.iso,.raw" onFile={setImageFile} />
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
                        <Button size="sm" variant="tertiary" className="rounded-full text-red-600" onPress={() => setConfirmReq({
                          title: "Delete base image?",
                          message: `The base image ${im.name} on this host will be permanently deleted. Nodes using it as their template will fail to start until it is replaced.`,
                          run: async () => {
                            try { await api.deleteBaseImage(im.name); toast("Image deleted", "success"); await load(); }
                            catch (e: any) { toast(e.message, "error"); }
                          },
                        })}>Delete</Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <h3 className="mb-2 mt-6 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Exposes (WireGuard clients)</h3>
              <div className="space-y-2.5 rounded-2xl bg-neutral-50 p-3.5 dark:bg-neutral-800/60">
                <p className="text-[12px] leading-relaxed text-neutral-500">
                  Clients connect to this host over WireGuard (UDP <span className="mono">{wgPort}</span>) and reach only the exposed workspace subnets.
                  Set the public endpoint below first, then create a client and download its config.
                </p>
                <div className="flex gap-2">
                  <input className="min-w-0 flex-1 rounded-lg border border-neutral-200 px-2.5 py-2 text-[13px] dark:border-neutral-700 dark:bg-neutral-800" value={wgEndpoint} onChange={(e) => setWgEndpoint(e.target.value)} placeholder="Public host IP or hostname" aria-label="Public endpoint for WireGuard clients" />
                  <Button size="sm" variant="secondary" className="shrink-0 rounded-full" onPress={async () => {
                    try { await api.wgSaveEndpoint(wgEndpoint); toast("Endpoint saved", "success"); }
                    catch (e: any) { toast(e.message, "error"); }
                  }}>Save</Button>
                </div>
                <div className="flex gap-2">
                  <input className="min-w-0 flex-1 rounded-lg border border-neutral-200 px-2.5 py-2 text-[13px] dark:border-neutral-700 dark:bg-neutral-800" value={wgName} onChange={(e) => setWgName(e.target.value)} placeholder="Client name (e.g. laptop)" aria-label="WireGuard client name" />
                  <Button size="sm" className="shrink-0 rounded-full bg-neutral-900 text-white dark:bg-white dark:text-neutral-900" isDisabled={!wgName.trim()} onPress={async () => {
                    try {
                      const r = await api.wgCreateClient(wgName.trim(), wgEndpoint || undefined);
                      setWgConfigOut(r.config);
                      toast(`Client ${r.name} created (${r.ip})`, "success");
                      setWgClients(await api.wgClients());
                    } catch (e: any) { toast(e.message, "error"); }
                  }}>Create client</Button>
                </div>
                {wgConfigOut ? (
                  <div>
                    <pre className="mono max-h-44 overflow-auto rounded-lg bg-neutral-900 p-3 text-[11px] leading-relaxed text-neutral-100">{wgConfigOut}</pre>
                    <Button size="sm" variant="secondary" className="mt-1.5 rounded-full" onPress={() => {
                      const blob = new Blob([wgConfigOut], { type: "text/plain" });
                      const a = document.createElement("a");
                      a.href = URL.createObjectURL(blob);
                      a.download = `${wgName.trim() || "client"}.conf`;
                      a.click();
                      URL.revokeObjectURL(a.href);
                    }}>Download .conf</Button>
                    <p className="mt-1 text-[11px] text-neutral-400">Contains the client private key. Shown once; store it safely.</p>
                  </div>
                ) : null}
                {wgClients.length ? (
                  <ul className="divide-y divide-neutral-100 rounded-xl border border-neutral-100 dark:divide-neutral-800 dark:border-neutral-800">
                    {wgClients.map((c) => (
                      <li key={c.name} className="flex items-center gap-2 px-3 py-2">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12px] font-medium">{c.name}</span>
                          <span className="mono block truncate text-[11px] text-neutral-400">{c.ip} · {c.public_key.slice(0, 12)}...</span>
                        </span>
                        <Button size="sm" variant="tertiary" className="rounded-full text-red-600" onPress={() => setConfirmReq({
                          title: "Delete this client?",
                          message: `WireGuard client ${c.name} will be removed from the Exposes server. Its config stops working immediately.`,
                          confirmLabel: "Delete client",
                          run: async () => {
                            try { await api.wgDeleteClient(c.name); toast("Client deleted", "success"); setWgClients(await api.wgClients()); }
                            catch (e: any) { toast(e.message, "error"); }
                          },
                        })}>Delete</Button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[12px] text-neutral-400">No WireGuard clients yet.</p>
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
            <ConfirmModal request={confirmReq} onClose={() => setConfirmReq(null)} />
          </motion.aside>
        </>
      ) : null}
    </AnimatePresence>
  );
}

export function ConfigConfirmHost({ request, onClose }: { request: ConfirmRequest | null; onClose: () => void }) {
  return <ConfirmModal request={request} onClose={onClose} />;
}

export function TerminalModal() {
  const uid = useStore((s) => s.consoleUid);
  const open = useStore((s) => s.consoleOpen);
  const setUid = useStore((s) => s.setConsoleUid);
  const ws = useStore((s) => s.workspace);
  const wrapRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const node = ws?.nodes.find((n) => n.uid === uid);

  // One xterm + websocket per console session. Closing the fullscreen view
  // only hides it (see below); reopening returns to the same live session
  // with its scrollback intact instead of starting over.
  useEffect(() => {
    if (!uid || !wrapRef.current) return;
    const term = new XTerm({ fontSize: 13, fontFamily: "'Geist Mono', monospace", theme: { background: "#111111", foreground: "#e8e8e8" }, cursorBlink: true });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(wrapRef.current);
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;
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
    ro.observe(wrapRef.current);
    return () => { ro.disconnect(); disp.dispose(); wsock.close(); term.dispose(); termRef.current = null; fitRef.current = null; };
  }, [uid]);

  useEffect(() => {
    if (open) {
      const raf = requestAnimationFrame(() => {
        try { fitRef.current?.fit(); } catch { /* noop */ }
        termRef.current?.focus();
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [open]);

  if (!uid) return null;

  return (
    <div
      role="dialog" aria-modal="true" aria-label={`Console for ${node?.name ?? ""}`}
      aria-hidden={!open}
      className={`fixed inset-0 z-[100] flex h-[100dvh] w-full flex-col bg-neutral-950 transition-opacity duration-200 ${
        open ? "visible opacity-100" : "invisible pointer-events-none opacity-0"
      }`}
    >
      <div className="relative z-20 flex items-center justify-between gap-3 px-4 pb-2 pt-[max(0.75rem,env(safe-area-inset-top))] text-neutral-100">
        <h2 className="min-w-0 truncate text-[14px] font-medium">Console: {node?.name ?? uid}</h2>
        <button
          type="button"
          aria-label="Close console (session stays open in the background)"
          title="Close (session stays open)"
          className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20"
          onClick={() => setUid(null)}
        >
          <Xmark className="size-4" />
        </button>
      </div>
      <div ref={wrapRef} className="min-h-0 flex-1 overflow-hidden px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-3" />
    </div>
  );
}
