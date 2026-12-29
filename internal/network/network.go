// Package network manages the host data plane via iproute2 (`ip`/`tc`):
// taps, per-link PtP bridges, unmanaged-switch bridges, tc tbf/netem
// impairment, and the flapping worker. Commands run through os/exec so the
// binary has no cgo/netlink dependency; failures surface as events/logs.
package network

import (
	"context"
	"hash/fnv"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

func run(ctx context.Context, args ...string) error {
	cmd := exec.CommandContext(ctx, "ip", args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("ip %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(string(out)))
	}
	return nil
}

func runTC(ctx context.Context, args ...string) error {
	cmd := exec.CommandContext(ctx, "tc", args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("tc %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(string(out)))
	}
	return nil
}

func linkExists(ctx context.Context, name string) bool {
	return exec.CommandContext(ctx, "ip", "link", "show", "dev", name).Run() == nil
}

func EnsureTap(ctx context.Context, name string) error {
	if !linkExists(ctx, name) {
		if err := run(ctx, "tuntap", "add", "dev", name, "mode", "tap"); err != nil {
			// A racing create or a tap inherited from a previous run is fine
			// as long as the device exists afterwards.
			if !linkExists(ctx, name) {
				return err
			}
		}
	}
	return run(ctx, "link", "set", name, "up")
}

// disableBridgeNetfilter turns off br_netfilter hook invocation for
// bridged traffic. With the common host default
// (bridge-nf-call-iptables=1), IP frames forwarded between bridge ports
// (tap-to-tap over a cable/switch bridge) traverse iptables/conntrack and
// are silently dropped, while ARP, broadcast, and host-local traffic keep
// working — guest-to-guest ping times out but DHCP succeeds. Caelia
// bridges are pure L2 segments and must not pass through the host
// firewall. The per-bridge nf_call sysfs attribute does not reliably
// override the global sysctl, so the global is what we set (best effort).
func disableBridgeNetfilter() {
	_ = os.WriteFile("/proc/sys/net/bridge/bridge-nf-call-iptables", []byte("0"), 0o644)
	_ = os.WriteFile("/proc/sys/net/bridge/bridge-nf-call-ip6tables", []byte("0"), 0o644)
}

func EnsureBridge(ctx context.Context, name string) error {
	if !linkExists(ctx, name) {
		if err := run(ctx, "link", "add", "name", name, "type", "bridge"); err != nil {
			if !linkExists(ctx, name) {
				return err
			}
		}
	}
	disableBridgeNetfilter()
	return run(ctx, "link", "set", name, "up")
}

// DisableOffloads turns off GRO/TSO/GSO on a tap interface. Virtual
// bridges plus offloaded segmentation have a history of dropping or
// corrupting frames with some guests (notably RouterOS CHR), which shows
// up as links that pass carrier but time out on ping.
func DisableOffloads(ctx context.Context, iface string) {
	if iface == "" {
		return
	}
	_ = exec.CommandContext(ctx, "ethtool", "-K", iface, "gro", "off", "tso", "off", "gso", "off").Run()
}

func BridgeAdd(ctx context.Context, bridge, dev string) error {
	return run(ctx, "link", "set", dev, "master", bridge)
}

func SetLinkUp(ctx context.Context, name string, up bool) error {
	state := "down"
	if up {
		state = "up"
	}
	return run(ctx, "link", "set", name, state)
}

func DeleteLink(ctx context.Context, name string) error {
	_ = run(ctx, "link", "set", name, "down")
	return run(ctx, "link", "del", name)
}

// ApplyImpairment sets rate/delay/loss on a host interface (tap side).
// With only a rate it uses tbf; with delay/loss it uses netem (which also
// accepts rate). MTU clamping is applied when mtu > 0.
func ApplyImpairment(ctx context.Context, iface string, rateMbps, delayMs int, lossPct float64, mtu int) error {
	_ = runTC(ctx, "qdisc", "del", "dev", iface, "root")
	if mtu > 0 {
		_ = run(ctx, "link", "set", "dev", iface, "mtu", strconv.Itoa(mtu))
	}
	if rateMbps <= 0 && delayMs <= 0 && lossPct <= 0 {
		return nil
	}
	if delayMs > 0 || lossPct > 0 {
		args := []string{"qdisc", "add", "dev", iface, "root", "netem"}
		if delayMs > 0 {
			args = append(args, "delay", strconv.Itoa(delayMs)+"ms")
		}
		if lossPct > 0 {
			args = append(args, "loss", strconv.FormatFloat(lossPct, 'f', -1, 64)+"%")
		}
		if rateMbps > 0 {
			args = append(args, "rate", strconv.Itoa(rateMbps)+"mbit")
		}
		return runTC(ctx, args...)
	}
	return runTC(ctx, "qdisc", "add", "dev", iface, "root", "tbf",
		"rate", strconv.Itoa(rateMbps)+"mbit", "burst", "32kbit", "latency", "400ms")
}

// TapStats returns rx/tx bytes for a host interface (0,0 on failure).
func TapStats(ctx context.Context, iface string) (rx, tx uint64) {
	cmd := exec.CommandContext(ctx, "ip", "-s", "link", "show", iface)
	out, err := cmd.Output()
	if err != nil {
		return 0, 0
	}
	lines := strings.Split(string(out), "\n")
	for i, ln := range lines {
		ln = strings.TrimSpace(ln)
		if strings.HasPrefix(ln, "RX:") && i+1 < len(lines) {
			f := strings.Fields(lines[i+1])
			if len(f) >= 1 {
				rx, _ = strconv.ParseUint(f[0], 10, 64)
			}
		}
		if strings.HasPrefix(ln, "TX:") && i+1 < len(lines) {
			f := strings.Fields(lines[i+1])
			if len(f) >= 1 {
				tx, _ = strconv.ParseUint(f[0], 10, 64)
			}
		}
	}
	return rx, tx
}

// Flapper toggles iface up/down until done is closed. onToggle reports state.
func Flapper(iface string, interval time.Duration, done <-chan struct{}, onToggle func(up bool)) {
	up := true
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-done:
			return
		case <-t.C:
			up = !up
			_ = SetLinkUp(context.Background(), iface, up)
			if onToggle != nil {
				onToggle(up)
			}
		}
	}
}

// BridgeNameForLink is the deterministic host bridge for a PtP cable /
// unmanaged-switch segment.
func BridgeNameForLink(id string) string {
	h := fnv.New32a()
	_, _ = h.Write([]byte(id))
	return fmt.Sprintf("br-%08x", h.Sum32())
}
