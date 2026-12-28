package store

import "fmt"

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
}

func eth(i int) PortDef {
	return PortDef{Label: fmt.Sprintf("ether%d", i), Kind: "ethernet", GuestIface: fmt.Sprintf("ether%d", i), Slot: "onboard"}
}

var Profiles = []Profile{
	{ID: "mikrotik-rb951ui-5ac2nd", Label: "RB951Ui-2HnD (5 port)", Type: "router", Firmware: "bios", Machine: "pc", NICModel: "virtio-net-pci", Image: "chr.qcow2", CPU: 1, RAMMB: 256, Locked: true,
		Ports: []PortDef{eth(1), eth(2), eth(3), eth(4), eth(5)}},
	{ID: "mikrotik-ccr1009-style", Label: "CCR1009-style (4 port, 1 combo + SFP+)", Type: "router", Firmware: "bios", Machine: "q35", NICModel: "virtio-net-pci", Image: "chr.qcow2", CPU: 2, RAMMB: 1024, Locked: true,
		Ports: []PortDef{
			{Label: "combo1", Kind: "combo", GuestIface: "ether1", Slot: "onboard"},
			{Label: "sfp1", Kind: "sfp+", GuestIface: "ether2", Slot: "onboard"},
			eth(3), eth(4),
		}},
	{ID: "router-chr-generic", Label: "CHR Generic (4 port)", Type: "router", Firmware: "bios", Machine: "pc", NICModel: "virtio-net-pci", Image: "chr.qcow2", CPU: 1, RAMMB: 512, Locked: true,
		Ports: []PortDef{eth(1), eth(2), eth(3), eth(4)}},
	{ID: "router-openwrt", Label: "OpenWrt Router (4 port)", Type: "router", Firmware: "bios", Machine: "pc", NICModel: "virtio-net-pci", Image: "openwrt.qcow2", CPU: 1, RAMMB: 256, Locked: true,
		Ports: []PortDef{eth(1), eth(2), eth(3), eth(4)}},
	{ID: "router-frr", Label: "FRR Router (4 port)", Type: "router", Firmware: "bios", Machine: "pc", NICModel: "virtio-net-pci", Image: "alpine-virt.qcow2", CPU: 1, RAMMB: 512, Locked: true,
		Ports: []PortDef{eth(1), eth(2), eth(3), eth(4)}},
	{ID: "switch-managed-openwrt", Label: "Managed Switch (OpenWrt, 5 port)", Type: "switch", Subtype: "managed", Firmware: "bios", Machine: "pc", NICModel: "virtio-net-pci", Image: "openwrt.qcow2", CPU: 1, RAMMB: 256, Locked: true,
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
			{Label: "copper1", Kind: "rj45", GuestIface: "copper1", Slot: "onboard"},
			{Label: "fiber1", Kind: "sfp", GuestIface: "fiber1", Slot: "onboard"},
		}},
	{ID: "passive-dsl-modem", Label: "DSL Modem", Type: "passive", Subtype: "dsl-modem", Firmware: "bios", Machine: "pc", CPU: 0, RAMMB: 0, Locked: true,
		Ports: []PortDef{
			{Label: "dsl1", Kind: "rj11", GuestIface: "dsl1", Slot: "onboard"},
			{Label: "lan1", Kind: "rj45", GuestIface: "lan1", Slot: "onboard"},
		}},
	{ID: "passive-cable-modem", Label: "Cable Modem", Type: "passive", Subtype: "cable-modem", Firmware: "bios", Machine: "pc", CPU: 0, RAMMB: 0, Locked: true,
		Ports: []PortDef{
			{Label: "coax1", Kind: "coax", GuestIface: "coax1", Slot: "onboard"},
			{Label: "lan1", Kind: "rj45", GuestIface: "lan1", Slot: "onboard"},
		}},
	{ID: "custom-node", Label: "Custom Node (bebas, non-hw)", Type: "custom", Firmware: "bios", Machine: "q35", NICModel: "virtio-net-pci", Image: "", CPU: 1, RAMMB: 512, Locked: false, Ports: []PortDef{}},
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

func IsBridgeSwitch(n *Node) bool {
	return n.Type == "switch" && n.Subtype == "unmanaged"
}

func IsVM(n *Node) bool {
	return !IsPassive(n) && !IsBridgeSwitch(n)
}
