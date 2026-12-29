package store

import (
	"fmt"
	"net"
)

// Profile is a hardware template snapshot. A node copies these values at
// creation time; later template edits never mutate existing nodes.
type Profile struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	Type      string `json:"type"` // router|switch|compute|passive|custom
	Subtype   string `json:"subtype,omitempty"`
	Firmware  string `json:"firmware"` // bios|uefi
	Machine   string `json:"machine"`  // pc|q35
	NICModel  string `json:"nic_model"`
	Image     string `json:"image"`
	CPU       int    `json:"cpu"`
	RAMMB     int    `json:"ram_mb"`
	Locked    bool   `json:"locked"`
	AddablePCIE bool `json:"addable_pcie,omitempty"`
	Ports     []PortDef `json:"ports"`
}

type PortDef struct {
	Label      string `json:"ui_label"`
	Kind       string `json:"kind"`
	GuestIface string `json:"guest_iface"`
	Slot       string `json:"slot"`
	SpeedMbps  int    `json:"speed_mbps,omitempty"`
}

func eth(i int) PortDef {
	return PortDef{Label: fmt.Sprintf("ether%d", i), Kind: "ethernet", GuestIface: fmt.Sprintf("ether%d", i), Slot: "onboard", SpeedMbps: 1000}
}

func eth100(i int) PortDef {
	d := eth(i)
	d.SpeedMbps = 100
	return d
}

// PortSpeedMbps resolves the hardware speed limit of a port (0 = unknown).
func PortSpeedMbps(p Port) int {
	if p.SpeedMbps > 0 {
		return p.SpeedMbps
	}
	switch p.Kind {
	case "sfp+":
		return 10000
	case "sfp":
		return 1000
	case "rj11":
		return 100
	case "coax":
		return 1000
	case "ethernet", "rj45", "combo":
		return 1000
	}
	return 0
}

// portFamilies maps a physical port kind to the cable families it accepts.
// Combo ports accept copper or SFP (never SFP+ here); everything else is
// strictly its own family, so an SFP port only ever mates with an SFP port.
func portFamilies(kind string) []string {
	switch kind {
	case "ethernet", "rj45":
		return []string{"copper"}
	case "sfp":
		return []string{"sfp"}
	case "sfp+":
		return []string{"sfp+"}
	case "combo":
		return []string{"copper", "sfp"}
	case "rj11":
		return []string{"dsl"}
	case "coax":
		return []string{"coax"}
	default:
		return []string{"copper"}
	}
}

// PortsCompatible reports whether two physical ports may be cabled together.
func PortsCompatible(a, b Port) bool {
	for _, fa := range portFamilies(a.Kind) {
		for _, fb := range portFamilies(b.Kind) {
			if fa == fb {
				return true
			}
		}
	}
	return false
}

// LinkSpeedCap is the slowest endpoint speed on a link (0 = uncapped).
func LinkSpeedCap(a, b Port) int {
	sa, sb := PortSpeedMbps(a), PortSpeedMbps(b)
	if sa == 0 {
		return sb
	}
	if sb == 0 {
		return sa
	}
	if sa < sb {
		return sa
	}
	return sb
}

// MediaProfileInfo describes a cable/media profile: its physical kind and
// its rated speed. The rated speed must not exceed the link speed cap.
type MediaProfileInfo struct {
	Kind      string `json:"kind"` // copper|fiber
	RateMbps  int    `json:"rate_mbps"`
	Label     string `json:"label"`
}

var MediaProfiles = map[string]MediaProfileInfo{
	"cat5-100m":    {Kind: "copper", RateMbps: 100, Label: "Cat5 · 100M"},
	"cat5e-1g":     {Kind: "copper", RateMbps: 1000, Label: "Cat5e · 1G"},
	"cat6-1g":      {Kind: "copper", RateMbps: 1000, Label: "Cat6 · 1G"},
	"cat6a-10g":    {Kind: "copper", RateMbps: 10000, Label: "Cat6A · 10G"},
	"cat7-10g":     {Kind: "copper", RateMbps: 10000, Label: "Cat7 · 10G"},
	"sfp-1g":       {Kind: "fiber", RateMbps: 1000, Label: "SFP-1G (fiber)"},
	"sfp+-10g-lr":  {Kind: "fiber", RateMbps: 10000, Label: "SFP+-10G LR (fiber)"},
	"double-sfp":   {Kind: "fiber", RateMbps: 10000, Label: "Double SFP (fiber)"},
	"dsl-asym":     {Kind: "copper", RateMbps: 100, Label: "DSL asymmetric"},
	"cable-asym":   {Kind: "copper", RateMbps: 1000, Label: "Cable asymmetric"},
}

var Profiles = []Profile{
	{ID: "mikrotik-rb951ui-5ac2nd", Label: "RB951Ui-2HnD (5 port)", Type: "router", Firmware: "bios", Machine: "pc", NICModel: "e1000", Image: "chr.qcow2", CPU: 1, RAMMB: 256, Locked: true,
		Ports: []PortDef{eth100(1), eth100(2), eth100(3), eth100(4), eth100(5)}},
	{ID: "mikrotik-ccr1009-style", Label: "CCR1009-style (4 port, 1 combo + SFP+)", Type: "router", Firmware: "bios", Machine: "q35", NICModel: "e1000", Image: "chr.qcow2", CPU: 2, RAMMB: 1024, Locked: true,
		Ports: []PortDef{
			{Label: "combo1", Kind: "combo", GuestIface: "ether1", Slot: "onboard", SpeedMbps: 1000},
			{Label: "sfp1", Kind: "sfp+", GuestIface: "ether2", Slot: "onboard", SpeedMbps: 10000},
			eth(3), eth(4),
		}},
	{ID: "router-chr-generic", Label: "CHR Generic (4 port)", Type: "router", Firmware: "bios", Machine: "pc", NICModel: "e1000", Image: "chr.qcow2", CPU: 1, RAMMB: 512, Locked: true,
		Ports: []PortDef{eth(1), eth(2), eth(3), eth(4)}},
	{ID: "router-openwrt", Label: "OpenWrt Router (4 port)", Type: "router", Firmware: "bios", Machine: "pc", NICModel: "virtio-net-pci", Image: "openwrt.qcow2", CPU: 1, RAMMB: 256, Locked: true,
		Ports: []PortDef{eth(1), eth(2), eth(3), eth(4)}},
	{ID: "router-frr", Label: "FRR Router (4 port)", Type: "router", Firmware: "bios", Machine: "pc", NICModel: "virtio-net-pci", Image: "alpine-virt.qcow2", CPU: 1, RAMMB: 512, Locked: true,
		Ports: []PortDef{eth(1), eth(2), eth(3), eth(4)}},
	{ID: "switch-managed-openwrt", Label: "Managed Switch (OpenWrt, 5 port)", Type: "switch", Subtype: "managed", Firmware: "bios", Machine: "pc", NICModel: "virtio-net-pci", Image: "openwrt-switch.qcow2", CPU: 1, RAMMB: 256, Locked: true,
		Ports: []PortDef{
			{Label: "port1", Kind: "ethernet", GuestIface: "eth0", Slot: "onboard"},
			{Label: "port2", Kind: "ethernet", GuestIface: "eth1", Slot: "onboard"},
			{Label: "port3", Kind: "ethernet", GuestIface: "eth2", Slot: "onboard"},
			{Label: "port4", Kind: "ethernet", GuestIface: "eth3", Slot: "onboard"},
			{Label: "port5", Kind: "ethernet", GuestIface: "eth4", Slot: "onboard"},
		}},
	{ID: "switch-unmanaged-4", Label: "Unmanaged Switch (Bridge, 4 port)", Type: "switch", Subtype: "unmanaged", Firmware: "bios", Machine: "pc", Image: "", CPU: 0, RAMMB: 0, Locked: true,
		Ports: []PortDef{
			{Label: "eno1", Kind: "ethernet", GuestIface: "eno1", Slot: "onboard"},
			{Label: "eno2", Kind: "ethernet", GuestIface: "eno2", Slot: "onboard"},
			{Label: "eno3", Kind: "ethernet", GuestIface: "eno3", Slot: "onboard"},
			{Label: "eno4", Kind: "ethernet", GuestIface: "eno4", Slot: "onboard"},
		}},
	{ID: "compute-laptop", Label: "Laptop (1× Ethernet)", Type: "compute", Subtype: "laptop", Firmware: "bios", Machine: "pc", NICModel: "virtio-net-pci", Image: "alpine-virt.qcow2", CPU: 1, RAMMB: 512, Locked: true,
		Ports: []PortDef{{Label: "ethernet 1", Kind: "ethernet", GuestIface: "eth0", Slot: "onboard"}}},
	{ID: "compute-pc", Label: "PC (1× onboard + PCIe)", Type: "compute", Subtype: "pc", Firmware: "bios", Machine: "pc", NICModel: "virtio-net-pci", Image: "alpine-virt.qcow2", CPU: 2, RAMMB: 1024, AddablePCIE: true,
		Ports: []PortDef{{Label: "ethernet 1", Kind: "ethernet", GuestIface: "eth0", Slot: "onboard"}}},
	{ID: "compute-server", Label: "Server (2× onboard + FMC/PCIe)", Type: "compute", Subtype: "server", Firmware: "bios", Machine: "q35", NICModel: "virtio-net-pci", Image: "alpine-virt.qcow2", CPU: 4, RAMMB: 4096, AddablePCIE: true,
		Ports: []PortDef{
			{Label: "ethernet 1", Kind: "ethernet", GuestIface: "eth0", Slot: "onboard"},
			{Label: "ethernet 2", Kind: "ethernet", GuestIface: "eth1", Slot: "onboard"},
		}},
	{ID: "passive-htb-converter", Label: "HTB Media Converter", Type: "passive", Subtype: "htb", Firmware: "bios", Machine: "pc", CPU: 0, RAMMB: 0, Locked: true,
		Ports: []PortDef{
			{Label: "copper1", Kind: "rj45", GuestIface: "copper1", Slot: "onboard", SpeedMbps: 100},
			{Label: "fiber1", Kind: "sfp", GuestIface: "fiber1", Slot: "onboard", SpeedMbps: 100},
		}},
	{ID: "passive-dsl-modem", Label: "DSL Modem", Type: "passive", Subtype: "dsl-modem", Firmware: "bios", Machine: "pc", CPU: 0, RAMMB: 0, Locked: true,
		Ports: []PortDef{
			{Label: "dsl1", Kind: "rj11", GuestIface: "dsl1", Slot: "onboard", SpeedMbps: 100},
			{Label: "lan1", Kind: "rj45", GuestIface: "lan1", Slot: "onboard", SpeedMbps: 1000},
		}},
	{ID: "passive-cable-modem", Label: "Cable Modem", Type: "passive", Subtype: "cable-modem", Firmware: "bios", Machine: "pc", CPU: 0, RAMMB: 0, Locked: true,
		Ports: []PortDef{
			{Label: "coax1", Kind: "coax", GuestIface: "coax1", Slot: "onboard"},
			{Label: "lan1", Kind: "rj45", GuestIface: "lan1", Slot: "onboard"},
		}},
	{ID: "custom-node", Label: "Custom Node (bebas, non-hw)", Type: "custom", Firmware: "bios", Machine: "q35", NICModel: "virtio-net-pci", Image: "", CPU: 1, RAMMB: 512, Locked: false, Ports: []PortDef{}},
	{ID: "cloud-nat-gateway", Label: "Cloud (Internet Gateway)", Type: "passive", Subtype: "cloud", Firmware: "bios", Machine: "pc", CPU: 0, RAMMB: 0, Locked: true,
		Ports: []PortDef{
			{Label: "cloud1", Kind: "ethernet", GuestIface: "cloud1", Slot: "onboard", SpeedMbps: 1000},
			{Label: "cloud2", Kind: "ethernet", GuestIface: "cloud2", Slot: "onboard", SpeedMbps: 1000},
			{Label: "cloud3", Kind: "ethernet", GuestIface: "cloud3", Slot: "onboard", SpeedMbps: 1000},
			{Label: "cloud4", Kind: "ethernet", GuestIface: "cloud4", Slot: "onboard", SpeedMbps: 1000},
		}},
	{ID: "exposes-wg", Label: "Exposes (WireGuard Access)", Type: "passive", Subtype: "expose", Firmware: "bios", Machine: "pc", CPU: 0, RAMMB: 0, Locked: true,
		Ports: []PortDef{
			{Label: "expose1", Kind: "ethernet", GuestIface: "expose1", Slot: "onboard", SpeedMbps: 1000},
			{Label: "expose2", Kind: "ethernet", GuestIface: "expose2", Slot: "onboard", SpeedMbps: 1000},
			{Label: "expose3", Kind: "ethernet", GuestIface: "expose3", Slot: "onboard", SpeedMbps: 1000},
			{Label: "expose4", Kind: "ethernet", GuestIface: "expose4", Slot: "onboard", SpeedMbps: 1000},
		}},
	{ID: "tailnet-segment", Label: "Tailnet (Tailscale Segment)", Type: "passive", Subtype: "tailnet", Firmware: "bios", Machine: "pc", CPU: 0, RAMMB: 0, Locked: true,
		Ports: []PortDef{
			{Label: "tailnet1", Kind: "ethernet", GuestIface: "tailnet1", Slot: "onboard", SpeedMbps: 1000},
			{Label: "tailnet2", Kind: "ethernet", GuestIface: "tailnet2", Slot: "onboard", SpeedMbps: 1000},
			{Label: "tailnet3", Kind: "ethernet", GuestIface: "tailnet3", Slot: "onboard", SpeedMbps: 1000},
			{Label: "tailnet4", Kind: "ethernet", GuestIface: "tailnet4", Slot: "onboard", SpeedMbps: 1000},
		}},
}

func ProfileByID(id string) (*Profile, bool) {
	for i := range Profiles {
		if Profiles[i].ID == id {
			return &Profiles[i], true
		}
	}
	return nil, false
}

// PCIBase returns the fixed PCI base for a slot class (PCI slot locking).
func PCIBase(slot string) int {
	switch slot {
	case "flexible_module":
		return 0x18
	case "pcie_nic":
		return 0x20
	default:
		return 0x10
	}
}

func IsPassive(n *Node) bool { return n.Type == "passive" }

// IsSegmentNode reports whether the node is a shared L2 segment with a
// host-side gateway address (cloud NAT, WireGuard exposes, tailnet).
func IsSegmentNode(n *Node) bool {
	return n.Subtype == "cloud" || n.Subtype == "expose" || n.Subtype == "tailnet"
}

// InterfaceCIDR returns the host gateway address on this segment node as
// an interface CIDR ("10.0.0.1/22"), i.e. exactly what gets assigned to
// the segment bridge. Subnet is stored in this interface form.
func (n *Node) InterfaceCIDR() string {
	if n.Subnet != "" {
		return n.Subnet
	}
	switch n.Subtype {
	case "cloud":
		return "10.0.0.1/22"
	case "expose":
		return "10.0.6.1/24"
	case "tailnet":
		return "10.0.7.1/24"
	}
	return ""
}

// SegmentSubnet returns the network CIDR containing the interface address
// (used for WireGuard AllowedIPs and Tailscale route advertisement).
func (n *Node) SegmentSubnet() string {
	if n.Subnet == "" {
		switch n.Subtype {
		case "cloud":
			return "10.0.0.0/22"
		case "expose":
			return "10.0.6.0/24"
		case "tailnet":
			return "10.0.7.0/24"
		}
		return ""
	}
	_, ipnet, err := net.ParseCIDR(n.Subnet)
	if err != nil {
		return n.Subnet
	}
	return ipnet.String()
}

func IsBridgeSwitch(n *Node) bool {
	return n.Type == "switch" && n.Subtype == "unmanaged"
}

func IsVM(n *Node) bool {
	return !IsPassive(n) && !IsBridgeSwitch(n)
}
