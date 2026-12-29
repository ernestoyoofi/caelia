package api

import (
	"context"
	"net/http"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/curve25519"

	"github.com/ernestoyoofi/caelia/internal/network"
	"github.com/ernestoyoofi/caelia/internal/store"
)

// ---------- segment nodes: Cloud (NAT), Exposes (WireGuard), Tailnet ----------

func segBridgeName(uid string) string {
	return "brseg-" + shortHash(uid)
}

func (s *Server) ensureSegmentBridge(ctx context.Context, n *store.Node) (string, error) {
	br := segBridgeName(n.UID)
	if err := network.EnsureBridge(ctx, br); err != nil {
		return "", err
	}
	// The configured value is an INTERFACE address (gateway IP/prefix),
	// assigned verbatim to the segment bridge.
	addr := n.InterfaceCIDR()
	if _, _, err := net.ParseCIDR(addr); err != nil {
		return br, fmt.Errorf("invalid segment interface IP %q: %w", addr, err)
	}
	// Best effort: the address may already be assigned.
	_ = exec.CommandContext(ctx, "ip", "addr", "add", addr, "dev", br).Run()
	_ = exec.CommandContext(ctx, "ip", "link", "set", br, "up").Run()
	// Host forwarding is required for NAT/routed segment traffic.
	_ = os.WriteFile("/proc/sys/net/ipv4/ip_forward", []byte("1"), 0o644)
	return br, nil
}

func (s *Server) nftApply(script string) error {
	cmd := exec.Command("nft", "-f", "-")
	cmd.Stdin = strings.NewReader(script)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("nft: %v: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func (s *Server) nftDeleteTable(table string) {
	_ = exec.Command("nft", "delete", "table", table).Run()
}

func (s *Server) applySegment(ctx context.Context, n *store.Node) error {
	br, err := s.ensureSegmentBridge(ctx, n)
	if err != nil {
		return err
	}
	switch n.Subtype {
	case "cloud":
		s.nftDeleteTable("inet caelia_cloud")
		script := fmt.Sprintf(`
table inet caelia_cloud {
  chain postrouting {
    type nat hook postrouting priority 100; policy accept;
    oifname != %q masquerade
  }
  chain forward {
    type filter hook forward priority 0; policy accept;
  }
}
`, br)
		if err := s.nftApply(script); err != nil {
			s.Emit("segment_warn", n.UID, n.Name+": NAT rules could not be applied ("+err.Error()+"); VMs reach only the local segment")
		}
	case "expose":
		s.nftDeleteTable("inet caelia_expose")
		s.applyWireGuard(ctx, n)
		_ = s.nftApply(fmt.Sprintf(`
table inet caelia_expose {
  chain forward {
    type filter hook forward priority 0; policy accept;
  }
}
`))
	case "tailnet":
		s.nftDeleteTable("inet caelia_tailnet")
		s.applyTailscale(ctx, n)
		_ = s.nftApply(`
table inet caelia_tailnet {
  chain forward {
    type filter hook forward priority 0; policy accept;
  }
}
`)
	}
	return nil
}

// activateSegment fully applies a segment (bridge interface IP plus
// NAT / WireGuard / Tailscale) and marks the node on/running. VM attach
// (cable or VM start) and startup reconciliation both go through here so
// a segment is never left half-alive: local gateway answering while the
// NAT/WG rules were never applied.
func (s *Server) activateSegment(ctx context.Context, n *store.Node) (string, error) {
	br := segBridgeName(n.UID)
	if err := s.applySegment(ctx, n); err != nil {
		return br, err
	}
	wasOn := n.Power == "on" && n.ObservedState == "running" && n.DesiredPower == "on"
	n.Power = "on"
	n.DesiredPower = "on"
	n.ObservedState = "running"
	_ = s.Store.SaveNode(n)
	if !wasOn {
		s.Emit("segment_active", n.UID, n.Name+" segment active")
	}
	return br, nil
}

func (s *Server) teardownSegment(ctx context.Context, n *store.Node) {
	br := segBridgeName(n.UID)
	switch n.Subtype {
	case "cloud":
		s.nftDeleteTable("inet caelia_cloud")
	case "expose":
		s.nftDeleteTable("inet caelia_expose")
		s.wgQuick(ctx, "down")
	case "tailnet":
		s.nftDeleteTable("inet caelia_tailnet")
	}
	_ = network.DeleteLink(ctx, br)
}

// ---------- WireGuard (Exposes) ----------

func (s *Server) exposePort() int {
	if v := os.Getenv("CAELIA_EXPOSE_PORT"); v != "" {
		if p, err := strconv.Atoi(v); err == nil && p > 0 && p < 65536 {
			return p
		}
	}
	return 4571
}

func wgKeypair() (privB64, pubB64 string, err error) {
	priv := make([]byte, 32)
	if _, err := rand.Read(priv); err != nil {
		return "", "", err
	}
	pub, err := curve25519.X25519(priv, curve25519.Basepoint)
	if err != nil {
		return "", "", err
	}
	return base64.StdEncoding.EncodeToString(priv), base64.StdEncoding.EncodeToString(pub), nil
}

func (s *Server) wgServerKeys() (priv, pub string) {
	priv = s.Store.Meta("wg_server_priv")
	pub = s.Store.Meta("wg_server_pub")
	if priv != "" && pub != "" {
		return priv, pub
	}
	p, pb, err := wgKeypair()
	if err != nil {
		return "", ""
	}
	_ = s.Store.SetMeta("wg_server_priv", p)
	_ = s.Store.SetMeta("wg_server_pub", pb)
	return p, pb
}

func (s *Server) wgQuick(ctx context.Context, action string) error {
	path := filepath.Join(s.DataDir, "wireguard", "caelia-expose.conf")
	cmd := exec.CommandContext(ctx, "wg-quick", action, path)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("wg-quick %s: %v: %s", action, err, strings.TrimSpace(string(out)))
	}
	return nil
}

func (s *Server) applyWireGuard(ctx context.Context, n *store.Node) {
	priv, _ := s.wgServerKeys()
	if priv == "" {
		s.Emit("segment_warn", n.UID, "Exposes: could not generate WireGuard server keys")
		return
	}
	dir := filepath.Join(s.DataDir, "wireguard")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		s.Emit("segment_warn", n.UID, "Exposes: "+err.Error())
		return
	}
	var b strings.Builder
	b.WriteString("[Interface]\n")
	b.WriteString("Address = 10.0.5.254/24\n")
	fmt.Fprintf(&b, "ListenPort = %d\n", s.exposePort())
	b.WriteString("PrivateKey = " + priv + "\n")
	for _, c := range s.Store.WGClients() {
		b.WriteString(fmt.Sprintf("\n[Peer]\n# %s\nPublicKey = %s\nAllowedIPs = %s/32\n", c.Name, c.PublicKey, c.IP))
	}
	path := filepath.Join(dir, "caelia-expose.conf")
	if err := os.WriteFile(path, []byte(b.String()), 0o600); err != nil {
		s.Emit("segment_warn", n.UID, "Exposes: cannot write wireguard config: "+err.Error())
		return
	}
	if _, err := exec.LookPath("wg-quick"); err != nil {
		s.Emit("segment_warn", n.UID, "Exposes: wg-quick not found on host; WireGuard server not started (segment bridge is local-only)")
		return
	}
	_ = s.wgQuick(ctx, "down")
	if err := s.wgQuick(ctx, "up"); err != nil {
		s.Emit("segment_warn", n.UID, "Exposes: "+err.Error())
		return
	}
	s.Emit("segment_ready", n.UID, fmt.Sprintf("Exposes WireGuard listening on UDP %d", s.exposePort()))
}

// exposedSubnets lists the workspace subnets WG clients may reach. It is
// deliberately never 0.0.0.0/0.
func (s *Server) exposedSubnets() []string {
	out := []string{}
	nodes, _ := s.Store.Nodes()
	for _, n := range nodes {
		if store.IsSegmentNode(&n) {
			out = append(out, n.SegmentSubnet())
		}
	}
	if len(out) == 0 {
		out = append(out, "10.0.6.0/24")
	}
	return out
}

var wgNameRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,32}$`)

func (s *Server) handleWGEndpoint(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]any{"endpoint": s.Store.Meta("expose_endpoint"), "port": s.exposePort()})
}

func (s *Server) handleWGSetEndpoint(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Endpoint string `json:"endpoint"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, 400, "invalid body")
		return
	}
	ep := strings.TrimSpace(req.Endpoint)
	if ep == "" {
		writeErr(w, 400, "endpoint (public host IP or hostname) is required")
		return
	}
	_ = s.Store.SetMeta("expose_endpoint", ep)
	s.Emit("expose_endpoint_saved", "", "Expose endpoint saved: "+ep)
	writeJSON(w, 200, map[string]any{"endpoint": ep, "port": s.exposePort()})
}

func (s *Server) handleWGClients(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.Store.WGClients())
}

func (s *Server) handleWGCreateClient(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name     string `json:"name"`
		Endpoint string `json:"endpoint"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, 400, "invalid body")
		return
	}
	name := strings.TrimSpace(req.Name)
	if !wgNameRe.MatchString(name) {
		writeErr(w, 400, "client name must be 1-32 chars of letters, digits, _ or -")
		return
	}
	for _, c := range s.Store.WGClients() {
		if c.Name == name {
			writeErr(w, 409, "a client with this name already exists")
			return
		}
	}
	endpoint := strings.TrimSpace(req.Endpoint)
	if endpoint == "" {
		endpoint = s.Store.Meta("expose_endpoint")
	}
	if endpoint == "" {
		writeErr(w, 400, "set the public endpoint (host IP or hostname) in Config first")
		return
	}
	priv, pub, err := wgKeypair()
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	// Next client address in 10.0.5.0/24 starting at .1 (host uses .254).
	used := map[string]bool{}
	for _, c := range s.Store.WGClients() {
		used[c.IP] = true
	}
	ip := ""
	for i := 1; i < 254; i++ {
		cand := fmt.Sprintf("10.0.5.%d", i)
		if !used[cand] {
			ip = cand
			break
		}
	}
	if ip == "" {
		writeErr(w, 500, "no free client addresses in 10.0.5.0/24")
		return
	}
	created := time.Now().UTC().Format(time.RFC3339)
	if err := s.Store.AddWGClient(store.WGClient{Name: name, PublicKey: pub, IP: ip, CreatedAt: created}); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	_, serverPub := s.wgServerKeys()
	allowed := strings.Join(s.exposedSubnets(), ", ")
	config := fmt.Sprintf(`[Interface]
PrivateKey = %s
Address = %s/32

[Peer]
PublicKey = %s
Endpoint = %s:%d
AllowedIPs = %s
PersistentKeepalive = 25
`, priv, ip, serverPub, endpoint, s.exposePort(), allowed)
	s.Emit("expose_client_created", "", "WireGuard client created: "+name+" ("+ip+")")
	// Re-apply the live server config if an Exposes node is running.
	if n := s.findSegmentNode("expose"); n != nil && n.ObservedState == "running" {
		s.applyWireGuard(r.Context(), n)
	}
	writeJSON(w, 201, map[string]any{"name": name, "ip": ip, "public_key": pub, "config": config})
}

func (s *Server) handleWGDeleteClient(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if err := s.Store.DeleteWGClient(name); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	s.Emit("expose_client_deleted", "", "WireGuard client deleted: "+name)
	if n := s.findSegmentNode("expose"); n != nil && n.ObservedState == "running" {
		s.applyWireGuard(r.Context(), n)
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (s *Server) findSegmentNode(subtype string) *store.Node {
	if nodes, err := s.Store.Nodes(); err == nil {
		for i := range nodes {
			if nodes[i].Subtype == subtype {
				return &nodes[i]
			}
		}
	}
	return nil
}

// ---------- Tailscale (Tailnet) ----------

func (s *Server) applyTailscale(ctx context.Context, n *store.Node) {
	key := s.Store.Meta("tailnet_key:" + n.UID)
	tsPath, err := exec.LookPath("tailscale")
	if err != nil {
		s.Emit("segment_warn", n.UID, n.Name+": tailscale binary not found on host; segment is local-only until tailscale is installed")
		return
	}
	if key == "" {
		s.Emit("segment_warn", n.UID, n.Name+": no tailscale auth key stored; create the node with an auth key or join the host manually")
		return
	}
	args := []string{"up", "--authkey", key, "--hostname", "caelia-" + shortHash(n.UID), "--advertise-routes", n.SegmentSubnet(), "--accept-dns=false"}
	cctx, cancel := context.WithTimeout(ctx, 120*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, tsPath, args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		s.Emit("segment_warn", n.UID, n.Name+": tailscale up failed: "+strings.TrimSpace(string(out)))
		return
	}
	s.Emit("segment_ready", n.UID, n.Name+": tailscale up, advertising "+n.SegmentSubnet()+" (approve the route in the Tailscale admin console if prompted)")
}


// handleTailnetStatus reports the host's Tailscale state (installed,
// logged in, node IP, hostname, and account) for the Tailnet UI.
func (s *Server) handleTailnetStatus(w http.ResponseWriter, r *http.Request) {
	out := map[string]any{"installed": false, "logged_in": false}
	path, err := exec.LookPath("tailscale")
	if err != nil {
		writeJSON(w, 200, out)
		return
	}
	out["installed"] = true
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	raw, err := exec.CommandContext(ctx, path, "status", "--json").Output()
	if err != nil {
		writeJSON(w, 200, out)
		return
	}
	var st struct {
		BackendState string `json:"BackendState"`
		Self         struct {
			HostName     string   `json:"HostName"`
			DNSName      string   `json:"DNSName"`
			TailscaleIPs []string `json:"TailscaleIPs"`
			User         struct {
				LoginName    string `json:"LoginName"`
				DisplayName  string `json:"DisplayName"`
			} `json:"User"`
		} `json:"Self"`
	}
	if json.Unmarshal(raw, &st) != nil {
		writeJSON(w, 200, out)
		return
	}
	out["logged_in"] = st.BackendState == "Running"
	if len(st.Self.TailscaleIPs) > 0 {
		out["ip"] = st.Self.TailscaleIPs[0]
	}
	if st.Self.HostName != "" {
		out["hostname"] = st.Self.HostName
	}
	acct := st.Self.User.LoginName
	if acct == "" {
		acct = st.Self.User.DisplayName
	}
	if acct != "" {
		out["account"] = acct
	}
	writeJSON(w, 200, out)
}
