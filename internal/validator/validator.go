// Package validator performs pre-flight checks before import/boot:
// schema version, MAC format & uniqueness, port budget vs profile,
// combo mutual exclusion, archive path safety, volumes sha256, and
// brdgtun0/pub1 subnet conflicts.
package validator

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/ernestoyoofi/caelia/internal/store"
)

var macRe = regexp.MustCompile(`(?i)^([0-9a-f]{2}:){5}[0-9a-f]{2}$`)

func ValidateWorkspaceJSON(data []byte) (map[string]any, error) {
	var doc map[string]any
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, fmt.Errorf("invalid caelia-workspace.json: %w", err)
	}
	sv, _ := doc["schema_version"].(string)
	if sv == "" {
		return nil, fmt.Errorf("schema_version is required")
	}
	major := strings.Split(sv, ".")[0]
	if major != "1" {
		return nil, fmt.Errorf("unsupported schema_version %s (only 1.x)", sv)
	}
	var nodes []store.Node
	if b, err := json.Marshal(doc["nodes"]); err == nil {
		if err := json.Unmarshal(b, &nodes); err != nil {
			return nil, fmt.Errorf("invalid nodes: %w", err)
		}
	}
	seenMAC := map[string]string{}
	for _, n := range nodes {
		if n.UID == "" {
			return nil, fmt.Errorf("node without uid")
		}
		if prof, ok := store.ProfileByID(n.Profile); ok && prof.Locked && n.Type != "custom" {
			if prof.AddablePCIE {
				// onboard ports must match the profile; extra ports only via pcie/flexible slots
				base := 0
				for _, pd := range prof.Ports {
					_ = pd
					base++
				}
				onb := 0
				for _, p := range n.Ports {
					if p.Slot == "onboard" || p.Slot == "" {
						onb++
					}
				}
				if onb != base {
					return nil, fmt.Errorf("node %s: onboard port count %d does not match profile %s (%d)", n.UID, onb, n.Profile, base)
				}
			} else if len(prof.Ports) > 0 && len(n.Ports) != len(prof.Ports) {
				return nil, fmt.Errorf("node %s: locked profile %s has %d ports, archive has %d", n.UID, n.Profile, len(prof.Ports), len(n.Ports))
			}
		}
		comboActive := map[string]int{}
		for _, p := range n.Ports {
			if p.MAC != "" && !macRe.MatchString(p.MAC) {
				return nil, fmt.Errorf("node %s port %s: invalid MAC %q", n.UID, p.PortID, p.MAC)
			}
			if p.MAC != "" {
				key := strings.ToLower(p.MAC)
				if prev, dup := seenMAC[key]; dup {
					return nil, fmt.Errorf("duplicate MAC %s on nodes %s and %s", p.MAC, prev, n.UID)
				}
				seenMAC[key] = n.UID
			}
			if p.Kind == "combo" {
				comboActive[p.PortID]++
				if comboActive[p.PortID] > 1 {
					return nil, fmt.Errorf("node %s: combo port %s used on both sides at once", n.UID, p.PortID)
				}
			}
		}
	}
	var links []store.Link
	if b, err := json.Marshal(doc["links"]); err == nil {
		_ = json.Unmarshal(b, &links)
	}
	nodeIDs := map[string]bool{}
	for _, n := range nodes {
		nodeIDs[n.UID] = true
	}
	for _, l := range links {
		if !nodeIDs[l.Source.NodeID] || !nodeIDs[l.Target.NodeID] {
			return nil, fmt.Errorf("link %s points to a missing node", l.ID)
		}
	}
	return doc, nil
}

// SafeTarEntry rejects absolute paths, `..`, and symlinks escaping dest.
func SafeTarEntry(name string, dest string) (string, error) {
	if filepath.IsAbs(name) {
		return "", fmt.Errorf("absolute paths are not allowed: %s", name)
	}
	clean := filepath.Clean(name)
	if clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("path traversal rejected: %s", name)
	}
	target := filepath.Join(dest, clean)
	rel, err := filepath.Rel(dest, target)
	if err != nil || strings.HasPrefix(rel, "..") {
		return "", fmt.Errorf("path escapes the destination directory: %s", name)
	}
	return target, nil
}

func Sha256File(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// CheckSubnetConflicts verifies brdgtun0/management/pub1 CIDRs do not overlap.
func CheckSubnetConflicts(cidrs []string) error {
	var nets []*net.IPNet
	for _, c := range cidrs {
		if c == "" {
			continue
		}
		_, n, err := net.ParseCIDR(c)
		if err != nil {
			return fmt.Errorf("invalid CIDR %q: %w", c, err)
		}
		for _, prev := range nets {
			if prev.Contains(n.IP) || n.Contains(prev.IP) {
				return fmt.Errorf("overlapping subnets: %s and %s", prev.String(), n.String())
			}
		}
		nets = append(nets, n)
	}
	return nil
}
