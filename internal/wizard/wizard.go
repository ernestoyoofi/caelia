// Package wizard generates the per-node config drive (mini cloud-init) for
// compute nodes: user/password, local DNS, and per-port IP configuration
// matched by port_id/MAC slot. The output is a small ISO9660 image built
// with xorrisofs when available; the base Alpine image reads it on first
// boot without modifying the base image.
package wizard

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/ernestoyoofi/caelia/internal/store"
)

type PortNet struct {
	PortID    string `json:"port_id"`
	GuestIface string `json:"guest_iface"`
	MAC       string `json:"mac"`
	Mode      string `json:"mode"` // dhcp|static
	Address   string `json:"address,omitempty"`
	Gateway   string `json:"gateway,omitempty"`
}

type Config struct {
	Username    string    `json:"username"`
	Password    string    `json:"password"`
	DNSInternal string    `json:"dns_internal,omitempty"`
	DNSServer   string    `json:"dns_server,omitempty"`
	Ports       []PortNet `json:"ports"`
	CustomQemuOpts string `json:"custom_qemu_opts,omitempty"`
}

// Generate writes the config-drive staging files for a node and, when
// xorrisofs is available, packs them into an ISO image. Without xorrisofs
// it returns the staging dir path and a nil ISO path (caller logs a warning).
func Generate(node *store.Node, cfg Config, outDir string) (isoPath string, err error) {
	if err := os.MkdirAll(outDir, 0o750); err != nil {
		return "", err
	}
	var b strings.Builder
	b.WriteString("# caelia-wizard v1\n")
	b.WriteString("username=" + cfg.Username + "\n")
	b.WriteString("dns_internal=" + cfg.DNSInternal + "\n")
	b.WriteString("dns_server=" + cfg.DNSServer + "\n")
	for _, p := range cfg.Ports {
		b.WriteString(fmt.Sprintf("port %s iface=%s mac=%s mode=%s addr=%s gw=%s\n",
			p.PortID, p.GuestIface, p.MAC, p.Mode, p.Address, p.Gateway))
	}
	if err := os.WriteFile(filepath.Join(outDir, "caelia-wizard.conf"), []byte(b.String()), 0o600); err != nil {
		return "", err
	}
	// Cloud-init payload (for images with cloud-init, and as a documented
	// declarative format other guests can consume directly).
	var ud strings.Builder
	ud.WriteString("#cloud-config\n")
	ud.WriteString("hostname: " + node.Name + "\n")
	if cfg.Username != "" {
		ud.WriteString("users:\n  - name: " + cfg.Username + "\n    plain_text_passwd: '" + strings.ReplaceAll(cfg.Password, "'", "") + "'\n    lock_passwd: false\n    sudo: ALL=(ALL) NOPASSWD:ALL\n    shell: /bin/sh\n")
	}
	ud.WriteString("packages:\n  - htop\n  - bind-tools\n  - iproute2\n  - iputils\n  - traceroute\n")
	if cfg.DNSServer != "" {
		ud.WriteString("manage_resolv_conf: true\nresolv_conf:\n  nameservers:\n    - " + cfg.DNSServer + "\n")
	}
	var ifaceLines []string
	for _, p := range cfg.Ports {
		if p.Mode == "static" && p.Address != "" {
			ifaceLines = append(ifaceLines, "    - ip addr add "+p.Address+" dev "+p.GuestIface, "    - ip link set "+p.GuestIface+" up")
		}
	}
	if len(ifaceLines) > 0 {
		ud.WriteString("runcmd:\n")
		for _, l := range ifaceLines { ud.WriteString(l + "\n") }
	}
	if err := os.WriteFile(filepath.Join(outDir, "user-data"), []byte(ud.String()), 0o600); err != nil {
		return "", err
	}
	md := "instance-id: " + node.UID + "\nlocal-hostname: " + node.Name + "\n"
	if err := os.WriteFile(filepath.Join(outDir, "meta-data"), []byte(md), 0o600); err != nil {
		return "", err
	}
	iso := filepath.Join(outDir, "configdrive.iso")
	for _, tool := range []string{"xorrisofs", "genisoimage", "mkisofs"} {
		path, err := exec.LookPath(tool)
		if err != nil {
			continue
		}
		cmd := exec.Command(path, "-quiet", "-volid", "CAELIAwiz", "-joliet", "-rock", "-o", iso, outDir)
		if out, err := cmd.CombinedOutput(); err == nil {
			return iso, nil
		} else {
			return "", fmt.Errorf("%s: %w: %s", tool, err, strings.TrimSpace(string(out)))
		}
	}
	return "", nil // staging only; caller warns
}
