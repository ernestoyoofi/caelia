import type { CaeliaNode, Port } from "./types";

// Mirror of the backend cabling rules (store/profiles.go): fixed physical
// port families, per-hardware speed caps, and the media catalogue.

export interface MediaInfo {
  id: string;
  kind: "copper" | "fiber";
  rate: number;
  label: string;
}

export const MEDIA_CATALOG: MediaInfo[] = [
  { id: "cat5-100m", kind: "copper", rate: 100, label: "Cat5 · 100M" },
  { id: "cat5e-1g", kind: "copper", rate: 1000, label: "Cat5e · 1G" },
  { id: "cat6-1g", kind: "copper", rate: 1000, label: "Cat6 · 1G" },
  { id: "cat6a-10g", kind: "copper", rate: 10000, label: "Cat6A · 10G" },
  { id: "cat7-10g", kind: "copper", rate: 10000, label: "Cat7 · 10G" },
  { id: "sfp-1g", kind: "fiber", rate: 1000, label: "SFP-1G (fiber)" },
  { id: "sfp+-10g-lr", kind: "fiber", rate: 10000, label: "SFP+-10G LR (fiber)" },
  { id: "double-sfp", kind: "fiber", rate: 10000, label: "Double SFP (fiber)" },
  { id: "dsl-asym", kind: "copper", rate: 100, label: "DSL asymmetric" },
  { id: "cable-asym", kind: "copper", rate: 1000, label: "Cable asymmetric" },
];

export function portFamilies(kind: string): string[] {
  switch (kind) {
    case "ethernet": case "rj45": return ["copper"];
    case "sfp": return ["sfp"];
    case "sfp+": return ["sfp+"];
    case "combo": return ["copper", "sfp"];
    case "rj11": return ["dsl"];
    case "coax": return ["coax"];
    default: return ["copper"];
  }
}

export function portsCompatible(aKind: string, bKind: string): boolean {
  return portFamilies(aKind).some((f) => portFamilies(bKind).includes(f));
}

export function portSpeed(p: Port): number {
  if (p.speed_mbps && p.speed_mbps > 0) return p.speed_mbps;
  switch (p.kind) {
    case "sfp+": return 10000;
    case "sfp": return 1000;
    case "rj11": return 100;
    case "coax": return 1000;
    case "ethernet": case "rj45": case "combo": return 1000;
    default: return 0;
  }
}

export function linkSpeedCap(a: Port, b: Port): number {
  const sa = portSpeed(a), sb = portSpeed(b);
  if (!sa) return sb;
  if (!sb) return sa;
  return Math.min(sa, sb);
}

// allowedMedia returns the media profiles this exact cabling may use:
// physical family must match, fiber needs an SFP-side port or a passive
// converter, and the rated speed must fit the slowest endpoint.
export function allowedMedia(
  srcNode: CaeliaNode, srcPort: Port,
  dstNode: CaeliaNode, dstPort: Port,
): MediaInfo[] {
  const cap = linkSpeedCap(srcPort, dstPort);
  const passive = srcNode.type === "passive" || dstNode.type === "passive";
  const fiberSide = (p: Port) => p.kind === "sfp" || p.kind === "sfp+" || p.kind === "combo";
  const copperSide = (p: Port) => p.kind === "ethernet" || p.kind === "rj45" || p.kind === "combo";
  return MEDIA_CATALOG.filter((m) => {
    if (cap > 0 && m.rate > cap) return false;
    if (m.kind === "fiber") return fiberSide(srcPort) || fiberSide(dstPort) || passive;
    return copperSide(srcPort) || copperSide(dstPort) || passive;
  });
}

export function mediaInfo(id: string): MediaInfo | undefined {
  return MEDIA_CATALOG.find((m) => m.id === id);
}
