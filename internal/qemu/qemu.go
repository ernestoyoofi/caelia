// Package qemu builds and supervises one qemu-system-x86_64 process per VM
// node: deterministic PCI slots/MACs (via -netdev tap + -device), qcow2
// overlays on read-only base images, QMP over a Unix socket, and a serial
// Unix socket bridged to WebSocket TTY. QEMU is spawned detached (-daemonize
// equivalent via pidfile) so it keeps running if the backend dies; the
// reconciler re-adopts it through the QMP socket on startup.
package qemu

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/ernestoyoofi/caelia/internal/store"
)

type Runner struct {
	DataDir     string
	BaseDir     string
	RuntimeDir  string // QMP + serial sockets + pidfiles
	QemuBinary  string
	OnEvent     func(kind, nodeUID, msg string)
	OnTelemetry func(nodeUID string, tel Telemetry)
	// NetMode is "tap" (native /dev/net/tun, full features) or "socket"
	// (QEMU socket/multicast fallback when tap is unavailable on the host).
	NetMode string

	mu       sync.Mutex
	prevTick map[string]prevSample

	netdevOverride map[string]string
	netMu          sync.Mutex

	sessionsMu sync.Mutex
	sessions   map[string]*qmpSession
}

type prevSample struct {
	ticks uint64
	at    time.Time
}

type Telemetry struct {
	CPUPercent float64 `json:"cpu_percent"`
	RAMMB      uint64  `json:"ram_mb"`
	RxBytes    uint64  `json:"rx_bytes"`
	TxBytes    uint64  `json:"tx_bytes"`
	GuestAgent bool    `json:"guest_agent"`
	UptimeSec  int64   `json:"uptime_sec"`
}

func (r *Runner) log(kind, uid, msg string) {
	if r.OnEvent != nil {
		r.OnEvent(kind, uid, msg)
	}
}

// cpuModel picks "host" under KVM and a portable model under TCG fallback
// (the "host" model requires KVM/HVF and aborts otherwise).
func cpuModel() string {
	if _, err := os.Stat("/dev/kvm"); err == nil {
		return "host"
	}
	return "qemu64"
}

func (r *Runner) socketDir(uid string) string {
	d := filepath.Join(r.RuntimeDir, uid)
	_ = os.MkdirAll(d, 0o700)
	return d
}
func (r *Runner) QMPPath(uid string) string    { return filepath.Join(r.socketDir(uid), "qmp.sock") }
func (r *Runner) SerialPath(uid string) string { return filepath.Join(r.socketDir(uid), "serial.sock") }
func (r *Runner) AgentPath(uid string) string  { return filepath.Join(r.socketDir(uid), "agent.sock") }
func (r *Runner) PIDPath(uid string) string    { return filepath.Join(r.socketDir(uid), "qemu.pid") }
func (r *Runner) OverlayPath(uid string) string {
	return filepath.Join(r.DataDir, "nodes", uid, "disk0.qcow2")
}

func (r *Runner) EnsureOverlay(n *store.Node) error {
	ov := r.OverlayPath(n.UID)
	if ovAbs, err := filepath.Abs(ov); err == nil {
		ov = ovAbs
	}
	if n.Image == "" {
		if _, err := os.Stat(ov); err == nil {
			return nil // existing disk without a base (custom nodes)
		}
		return fmt.Errorf("this node has no base image set (image is empty)")
	}
	if strings.HasSuffix(strings.ToLower(n.Image), ".iso") {
		// ISO install flow: blank boot disk + the ISO attached as CD-ROM.
		iso := filepath.Join(r.BaseDir, n.Image)
		if abs, err := filepath.Abs(iso); err == nil { iso = abs }
		if _, err := os.Stat(iso); err != nil {
			return fmt.Errorf("install ISO %q not found: expected file %s (upload it in Config > Base images)", n.Image, iso)
		}
		if _, err := os.Stat(ov); err == nil {
			return nil
		}
		_ = os.MkdirAll(filepath.Dir(ov), 0o755)
		out, err := exec.Command("qemu-img", "create", "-f", "qcow2", ov, "8G").CombinedOutput()
		if err != nil {
			return fmt.Errorf("qemu-img create (blank disk for ISO install): %w: %s", err, strings.TrimSpace(string(out)))
		}
		return nil
	}
	// Always absolute: a relative backing path breaks as soon as the server
	// is launched from another directory ("Could not open backing file").
	base := filepath.Join(r.BaseDir, n.Image)
	if abs, err := filepath.Abs(base); err == nil {
		base = abs
	}
	if _, err := os.Stat(base); err != nil {
		return fmt.Errorf("base image %q not found: expected file %s (upload it in Config > Base images, or place it in the base-images folder on the host)", n.Image, base)
	}
	if _, err := os.Stat(ov); err == nil {
		// Repair overlays whose backing file cannot be opened (typically a
		// relative path recorded by older builds). qemu-img check fails on a
		// missing backing file; rebase -u repoints it at the absolute base
		// path without touching guest data. qemu-img info is not usable here
		// because it refuses to open overlays with a broken backing chain.
		if out, err := exec.Command("qemu-img", "check", ov).CombinedOutput(); err != nil {
			backing, _ := r.backingFile(ov)
			cmd := exec.Command("qemu-img", "rebase", "-u", "-b", base, "-F", "qcow2", ov)
			out2, err2 := cmd.CombinedOutput()
			if err2 != nil {
				return fmt.Errorf("disk overlay is broken (backing file %q missing?): check: %s; rebase to %s failed: %s", backing, strings.TrimSpace(string(out)), base, strings.TrimSpace(string(out2)))
			}
			if out3, err3 := exec.Command("qemu-img", "check", ov).CombinedOutput(); err3 != nil {
				return fmt.Errorf("disk overlay still broken after rebase to %s: %s", base, strings.TrimSpace(string(out3)))
			}
			r.log("overlay_rebased", n.UID, "backing file repaired to "+base)
		}
		return nil
	}
	_ = os.MkdirAll(filepath.Dir(ov), 0o755)
	cmd := exec.Command("qemu-img", "create", "-f", "qcow2", "-F", "qcow2", "-b", base, ov)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("qemu-img create: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func (r *Runner) backingFile(ov string) (string, error) {
	out, err := exec.Command("qemu-img", "info", "--output=json", ov).Output()
	if err != nil {
		return "", err
	}
	var info struct {
		BackingFilename string `json:"backing-filename"`
	}
	if err := json.Unmarshal(out, &info); err != nil {
		return "", err
	}
	return info.BackingFilename, nil
}

func (r *Runner) ResetDisk(n *store.Node) error {
	ov := r.OverlayPath(n.UID)
	_ = os.Remove(ov)
	return r.EnsureOverlay(n)
}

// ProbeNetMode reports "tap" when a tap device can actually be created on
// this host (the native, fastest path), and "socket" otherwise. The probe
// creates and immediately deletes a throwaway tap interface.
func ProbeNetMode() string {
	if _, err := os.Stat("/dev/net/tun"); err != nil {
		return "socket"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := exec.CommandContext(ctx, "ip", "tuntap", "add", "dev", "caelia-probe0", "mode", "tap").Run(); err != nil {
		return "socket"
	}
	_ = exec.CommandContext(ctx, "ip", "link", "del", "caelia-probe0").Run()
	return "tap"
}

// uefiFiles returns the OVMF code path and the per-VM vars destination.
// With SecureBoot it prefers the secboot firmware variants when present.
func (r *Runner) uefiFiles(n *store.Node) (code, varsDest string) {
	code = filepath.Join(r.BaseDir, "OVMF_CODE.fd")
	if n.SecureBoot {
		if _, err := os.Stat(filepath.Join(r.BaseDir, "OVMF_CODE.secboot.fd")); err == nil {
			code = filepath.Join(r.BaseDir, "OVMF_CODE.secboot.fd")
		}
	}
	varsDest = filepath.Join(r.RuntimeDir, n.UID, "OVMF_VARS.fd")
	if n.SecureBoot {
		varsDest = filepath.Join(r.RuntimeDir, n.UID, "OVMF_VARS.secboot.fd")
	}
	return code, varsDest
}

func (r *Runner) uefiVarsTemplate(n *store.Node) string {
	if n.SecureBoot {
		cand := filepath.Join(r.BaseDir, "OVMF_VARS.secboot.fd")
		if _, err := os.Stat(cand); err == nil {
			return cand
		}
	}
	return filepath.Join(r.BaseDir, "OVMF_VARS.fd")
}

// BuildArgs constructs the qemu-system-x86_64 command line. Ethernet area
// (-netdev/-device for NICs, MACs, PCI slots) is owned by Caelia; user
// custom options may not redefine it (enforced by ValidateCustomOpts).
// netdevOverride, when set for a port, replaces the default tap netdev
// (used by the socket/multicast fallback networking mode).
type StartOptions struct {
	ConfigDrive    string
	NetdevOverride map[string]string
	ExtraDisks     []string // additional mounted qcow2 paths (excluding boot disk)
	ISOPath        string   // install ISO attached as CD-ROM (empty = none)
	CloudInitPath  string   // cloud-init ISO attached as CD-ROM (empty = none)
}

func (r *Runner) BuildArgs(n *store.Node, configDrive string, netdevOverride map[string]string) ([]string, error) {
	return r.BuildArgsOpts(n, StartOptions{ConfigDrive: configDrive, NetdevOverride: netdevOverride})
}

func (r *Runner) BuildArgsOpts(n *store.Node, opts StartOptions) ([]string, error) {
	netdevOverride := opts.NetdevOverride
	configDrive := opts.ConfigDrive
	machine := n.Machine + ",accel=kvm:tcg"
	if n.SecureBoot && n.Firmware == "uefi" {
		machine += ",smm=on"
	}
	args := []string{
		"-name", "caelia-" + n.UID,
		"-machine", machine,
		"-cpu", cpuModel(),
		"-m", strconv.Itoa(n.RAMMB),
		"-smp", strconv.Itoa(max(1, n.CPU)),
		"-display", "none",
		"-monitor", "none",
	}
	if n.Firmware == "uefi" {
		code, vars := r.uefiFiles(n)
		args = append(args, "-drive", "if=pflash,format=raw,readonly=on,file="+code)
		args = append(args, "-drive", "if=pflash,format=raw,file="+vars)
		if n.SecureBoot {
			args = append(args, "-global", "driver=cfi.pflash01,property=secure,value=on")
		}
	}
	args = append(args,
		"-drive", "file="+r.OverlayPath(n.UID)+",if=virtio,format=qcow2",
		"-qmp", "unix:"+r.QMPPath(n.UID)+",server=on,wait=off",
		"-serial", "unix:"+r.SerialPath(n.UID)+",server=on,wait=off",
		"-chardev", "socket,id=agent,path="+r.AgentPath(n.UID)+",server=on,wait=off",
		"-device", "virtio-serial-pci,id=virtio-serial0",
		"-device", "virtserialport,bus=virtio-serial0.0,chardev=agent,id=channel0,name=org.qemu.guest_agent.0",
		"-pidfile", r.PIDPath(n.UID),
		"-daemonize",
	)
	if configDrive != "" {
		args = append(args, "-drive", "file="+configDrive+",if=ide,format=raw,readonly=on")
	}
	for _, extra := range opts.ExtraDisks {
		args = append(args, "-drive", "file="+extra+",if=virtio,format=qcow2")
	}
	if opts.ISOPath != "" {
		args = append(args, "-drive", "file="+opts.ISOPath+",media=cdrom,readonly=on,if=ide,index=2")
	}
	if opts.CloudInitPath != "" {
		args = append(args, "-drive", "file="+opts.CloudInitPath+",media=cdrom,readonly=on,if=ide,index=3")
	}
	bootOrder := "c"
	switch n.BootPriority {
	case "cd":
		bootOrder = "d"
	case "network":
		bootOrder = "n"
	case "menu":
		bootOrder = "m"
	}
	args = append(args, "-boot", "order="+bootOrder)
	for i, p := range n.Ports {
		id := fmt.Sprintf("net%d", i)
		if override, ok := netdevOverride[p.PortID]; ok && override != "" {
			args = append(args, "-netdev", override)
		} else {
			args = append(args, "-netdev", "tap,id="+id+",ifname="+p.HostIf+",script=no,downscript=no")
		}
		// No bus= here: bus names differ between pc (pci.0) and q35, and
		// addr= alone lands on the first suitable bus on both machines.
		args = append(args, "-device", fmt.Sprintf("%s,netdev=%s,mac=%s,id=%s,addr=%s",
			n.NICModel, id, p.MAC, "nic"+p.PortID, p.PCIAddr))
	}
	if n.CustomQemuOpts != "" {
		extra, err := SplitArgs(n.CustomQemuOpts)
		if err != nil {
			return nil, err
		}
		args = append(args, extra...)
	}
	return args, nil
}

// ValidateCustomOpts rejects user options that would redefine the Caelia-owned
// ethernet area (for non-custom nodes). Custom nodes may define ethernet
// manually.
func ValidateCustomOpts(opts string, isCustom bool) error {
	if isCustom || strings.TrimSpace(opts) == "" {
		return nil
	}
	fields := strings.Fields(opts)
	for i, f := range fields {
		switch f {
		case "-netdev", "-nic":
			return fmt.Errorf("argument %s may not be set manually on non-custom nodes (the ethernet area is managed by Caelia)", f)
		case "-device":
			if i+1 < len(fields) {
				v := fields[i+1]
				if strings.Contains(v, "virtio-net") || strings.Contains(v, "e1000") || strings.Contains(v, "rtl8139") {
					return fmt.Errorf("the -device NIC argument may not be set manually on non-custom nodes")
				}
			}
		}
	}
	return nil
}

// SplitArgs splits a shell-like option string honoring single/double quotes.
func SplitArgs(s string) ([]string, error) {
	var out []string
	var cur strings.Builder
	var quote rune
	esc := false
	for _, c := range s {
		switch {
		case esc:
			cur.WriteRune(c)
			esc = false
		case c == '\\':
			esc = true
		case quote != 0:
			if c == quote {
				quote = 0
			} else {
				cur.WriteRune(c)
			}
		case c == '\'' || c == '"':
			quote = c
		case c == ' ' || c == '\t':
			if cur.Len() > 0 {
				out = append(out, cur.String())
				cur.Reset()
			}
		default:
			cur.WriteRune(c)
		}
	}
	if cur.Len() > 0 {
		out = append(out, cur.String())
	}
	return out, nil
}

// NetdevOverride is set by the API layer for the next Start call when the
// host runs in socket fallback mode (per-port -netdev strings).
func (r *Runner) SetNetdevOverride(m map[string]string) {
	r.netMu.Lock()
	r.netdevOverride = m
	r.netMu.Unlock()
}

func (r *Runner) getNetdevOverride() map[string]string {
	r.netMu.Lock()
	defer r.netMu.Unlock()
	return r.netdevOverride
}

func (r *Runner) Start(ctx context.Context, n *store.Node, opts StartOptions) error {
	if err := r.EnsureOverlay(n); err != nil {
		return err
	}
	bin := r.QemuBinary
	if bin == "" {
		bin = "qemu-system-x86_64"
	}
	args, err := r.BuildArgsOpts(n, opts)
	if err != nil {
		return err
	}
	// UEFI vars copy (once)
	if n.Firmware == "uefi" {
		_, varsDest := r.uefiFiles(n)
		vars := varsDest
		if _, err := os.Stat(vars); os.IsNotExist(err) {
			src := r.uefiVarsTemplate(n)
			b, err := os.ReadFile(src)
			if err != nil {
				return fmt.Errorf("OVMF_VARS.fd not found in base-images: %w", err)
			}
			_ = os.MkdirAll(filepath.Dir(vars), 0o700)
			_ = os.WriteFile(vars, b, 0o600)
		}
	}
	cmd := exec.CommandContext(ctx, bin, args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("qemu start: %w: %s", err, strings.TrimSpace(string(out)))
	}
	// wait briefly for pidfile + QMP
	for i := 0; i < 20; i++ {
		if pid := r.PID(n.UID); pid > 0 {
			return nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	return fmt.Errorf("qemu started but pidfile did not appear")
}

func (r *Runner) PID(uid string) int {
	b, err := os.ReadFile(r.PIDPath(uid))
	if err != nil {
		return 0
	}
	pid, _ := strconv.Atoi(strings.TrimSpace(string(b)))
	if pid > 0 {
		if p, err := os.FindProcess(pid); err == nil {
			if p.Signal(syscall.Signal(0)) == nil {
				return pid
			}
		}
	}
	return 0
}

func (r *Runner) Alive(uid string) bool { return r.PID(uid) > 0 }

// StartTime returns process start (unix seconds, best-effort via /proc).
func (r *Runner) StartTime(uid string) int64 {
	pid := r.PID(uid)
	if pid == 0 {
		return 0
	}
	st, err := os.Stat(fmt.Sprintf("/proc/%d", pid))
	if err != nil {
		return 0
	}
	return st.ModTime().Unix()
}

// --- QMP ---

type qmpClient struct {
	conn net.Conn
	r    *bufio.Reader
	w    *bufio.Writer
}

func (r *Runner) qmp(uid string) (*qmpClient, error) {
	conn, err := net.DialTimeout("unix", r.QMPPath(uid), 2*time.Second)
	if err != nil {
		return nil, err
	}
	c := &qmpClient{conn: conn, r: bufio.NewReader(conn), w: bufio.NewWriter(conn)}
	// greeting
	if _, err := c.recv(); err != nil {
		conn.Close()
		return nil, err
	}
	if _, err := c.call("qmp_capabilities", nil); err != nil {
		conn.Close()
		return nil, err
	}
	return c, nil
}

func (c *qmpClient) recv() (map[string]any, error) {
	line, err := c.r.ReadBytes('\n')
	if err != nil {
		return nil, err
	}
	var m map[string]any
	return m, json.Unmarshal(line, &m)
}

func (c *qmpClient) call(cmd string, args map[string]any) (map[string]any, error) {
	req := map[string]any{"execute": cmd}
	if args != nil {
		req["arguments"] = args
	}
	b, _ := json.Marshal(req)
	_ = c.conn.SetDeadline(time.Now().Add(10 * time.Second))
	if _, err := c.w.Write(append(b, '\n')); err != nil {
		return nil, err
	}
	if err := c.w.Flush(); err != nil {
		return nil, err
	}
	for {
		m, err := c.recv()
		if err != nil {
			return nil, err
		}
		if _, ok := m["event"]; ok {
			continue // async event, keep reading the response
		}
		if e, ok := m["error"]; ok {
			return nil, fmt.Errorf("qmp %s: %v", cmd, e)
		}
		return m, nil
	}
}

// qmpSession is the single shared QMP connection for one VM. QEMU's QMP
// unix server accepts one client at a time, so the event watcher, status
// queries, power commands, and network counters all multiplex over this
// connection (responses routed by JSON-RPC id).
type qmpSession struct {
	conn       net.Conn
	r          *bufio.Reader
	wmu        sync.Mutex
	mu         sync.Mutex
	pending    map[int]chan map[string]any
	nextID     int
	onShutdown func(guest bool)
	done       chan struct{}
	once       sync.Once
}

func (r *Runner) sessionFor(uid string) (*qmpSession, error) {
	r.sessionsMu.Lock()
	defer r.sessionsMu.Unlock()
	if r.sessions == nil {
		r.sessions = map[string]*qmpSession{}
	}
	if s, ok := r.sessions[uid]; ok {
		select {
		case <-s.done:
		default:
			return s, nil
		}
		delete(r.sessions, uid)
	}
	s, err := r.dialSession(uid)
	if err != nil {
		return nil, err
	}
	r.sessions[uid] = s
	go s.readLoop(r, uid)
	return s, nil
}

func (r *Runner) dialSession(uid string) (*qmpSession, error) {
	conn, err := net.DialTimeout("unix", r.QMPPath(uid), 3*time.Second)
	if err != nil {
		return nil, err
	}
	_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
	s := &qmpSession{
		conn:    conn,
		r:       bufio.NewReader(conn),
		pending: map[int]chan map[string]any{},
		done:    make(chan struct{}),
	}
	// greeting + capability negotiation happen before the reader starts
	if _, err := s.recvLine(); err != nil {
		conn.Close()
		return nil, err
	}
	if _, err := s.writeLine(map[string]any{"execute": "qmp_capabilities"}); err != nil {
		conn.Close()
		return nil, err
	}
	if _, err := s.recvLine(); err != nil {
		conn.Close()
		return nil, err
	}
	_ = conn.SetDeadline(time.Time{})
	return s, nil
}

func (s *qmpSession) recvLine() (map[string]any, error) {
	line, err := s.r.ReadBytes('\n')
	if err != nil {
		return nil, err
	}
	var m map[string]any
	return m, json.Unmarshal(line, &m)
}

func (s *qmpSession) writeLine(v map[string]any) (map[string]any, error) {
	b, _ := json.Marshal(v)
	s.wmu.Lock()
	defer s.wmu.Unlock()
	_, err := s.conn.Write(append(b, '\n'))
	return v, err
}

func (s *qmpSession) readLoop(r *Runner, uid string) {
	defer s.once.Do(func() { close(s.done) })
	defer func() {
		r.sessionsMu.Lock()
		if r.sessions[uid] == s {
			delete(r.sessions, uid)
		}
		r.sessionsMu.Unlock()
	}()
	for {
		m, err := s.recvLine()
		if err != nil {
			return
		}
		if ev, _ := m["event"].(string); ev == "SHUTDOWN" {
			guest := false
			if data, ok := m["data"].(map[string]any); ok {
				if g, ok := data["guest"].(bool); ok {
					guest = g
				}
			}
			s.mu.Lock()
			cb := s.onShutdown
			s.mu.Unlock()
			if cb != nil {
				cb(guest)
			}
			continue
		}
		if idf, ok := m["id"].(float64); ok {
			s.mu.Lock()
			ch, okc := s.pending[int(idf)]
			s.mu.Unlock()
			if okc {
				select {
				case ch <- m:
				default:
				}
			}
		}
	}
}

func (s *qmpSession) call(cmd string, args map[string]any) (map[string]any, error) {
	s.mu.Lock()
	s.nextID++
	id := s.nextID
	ch := make(chan map[string]any, 1)
	s.pending[id] = ch
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.pending, id)
		s.mu.Unlock()
	}()
	req := map[string]any{"execute": cmd, "id": id}
	if args != nil {
		req["arguments"] = args
	}
	if _, err := s.writeLine(req); err != nil {
		return nil, err
	}
	select {
	case m := <-ch:
		if e, ok := m["error"]; ok {
			return nil, fmt.Errorf("qmp %s: %v", cmd, e)
		}
		return m, nil
	case <-s.done:
		return nil, fmt.Errorf("qmp session closed")
	case <-time.After(10 * time.Second):
		return nil, fmt.Errorf("qmp %s timed out", cmd)
	}
}

// EnsureSession creates (or reuses) the shared QMP session for a VM and
// registers the guest-shutdown callback. It returns once connected.
func (r *Runner) EnsureSession(uid string, onShutdown func(guest bool)) error {
	s, err := r.sessionFor(uid)
	if err != nil {
		return err
	}
	if onShutdown != nil {
		s.mu.Lock()
		s.onShutdown = onShutdown
		s.mu.Unlock()
	}
	return nil
}

func (r *Runner) QMPStatus(uid string) (string, bool) {
	s, err := r.sessionFor(uid)
	if err != nil {
		return "", false
	}
	resp, err := s.call("query-status", nil)
	if err != nil {
		return "", false
	}
	if ret, ok := resp["return"].(map[string]any); ok {
		if st, ok := ret["status"].(string); ok {
			return st, true
		}
	}
	return "", false
}

func (r *Runner) QMPSend(uid, cmd string) error {
	s, err := r.sessionFor(uid)
	if err != nil {
		return err
	}
	_, err = s.call(cmd, nil)
	return err
}

// SetNICLink sets the guest-visible carrier state of one NIC (QMP set_link).
// The name is tried as netdev id first, then as device id.
func (r *Runner) SetNICLink(uid, netdevID, deviceID string, up bool) error {
	s, err := r.sessionFor(uid)
	if err != nil {
		return err
	}
	if _, err := s.call("set_link", map[string]any{"name": netdevID, "up": up}); err == nil {
		return nil
	}
	_, err = s.call("set_link", map[string]any{"name": deviceID, "up": up})
	return err
}

// NetStats returns summed rx/tx bytes across all NICs of the VM, read from
// QEMU itself. This works in socket fallback mode where no host tap
// interface exists to count from.
func (r *Runner) NetStats(uid string) (rx, tx uint64, ok bool) {
	s, err := r.sessionFor(uid)
	if err != nil {
		return 0, 0, false
	}
	for _, cmd := range []string{"query-nic", "query-netdev"} {
		resp, err := s.call(cmd, nil)
		if err != nil {
			continue
		}
		list, _ := resp["return"].([]any)
		var found bool
		for _, item := range list {
			m, _ := item.(map[string]any)
			for k, v := range m {
				f, isNum := v.(float64)
				if !isNum {
					continue
				}
				switch strings.ToLower(k) {
				case "rx-bytes", "rx_bytes", "rxbytes", "received-bytes":
					rx += uint64(f)
					found = true
				case "tx-bytes", "tx_bytes", "txbytes", "sent-bytes":
					tx += uint64(f)
					found = true
				}
			}
		}
		if found {
			return rx, tx, true
		}
	}
	return 0, 0, false
}

// PowerDown requests graceful ACPI shutdown and waits up to timeout.
func (r *Runner) PowerDown(uid string, timeout time.Duration) error {
	_ = r.QMPSend(uid, "system_powerdown")
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if !r.Alive(uid) {
			return nil
		}
		time.Sleep(500 * time.Millisecond)
	}
	return fmt.Errorf("guest did not power down within %s", timeout)
}

func (r *Runner) ForceQuit(uid string) error {
	_ = r.QMPSend(uid, "quit")
	if pid := r.PID(uid); pid > 0 {
		if p, err := os.FindProcess(pid); err == nil {
			_ = p.Kill()
		}
	}
	return nil
}

func (r *Runner) Freeze(uid string) error   { return r.QMPSend(uid, "stop") }
func (r *Runner) Unfreeze(uid string) error { return r.QMPSend(uid, "cont") }

// GuestAgentPing probes qemu-ga over its unix socket (best-effort detection).
func (r *Runner) GuestAgentPing(uid string) bool {
	conn, err := net.DialTimeout("unix", r.AgentPath(uid), 500*time.Millisecond)
	if err != nil {
		return false
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(1500 * time.Millisecond))
	req := map[string]any{"execute": "guest-ping"}
	b, _ := json.Marshal(req)
	if _, err := conn.Write(append(b, '\n')); err != nil {
		return false
	}
	buf := make([]byte, 4096)
	n, err := conn.Read(buf)
	if err != nil || n == 0 {
		return false
	}
	var m map[string]any
	if json.Unmarshal(buf[:n], &m) != nil {
		return false
	}
	_, ok := m["return"]
	return ok
}

// SampleTelemetry gathers host-side telemetry for a running VM.
func (r *Runner) SampleTelemetry(n *store.Node, sampleNet func(iface string) (rx, tx uint64)) Telemetry {
	tel := Telemetry{GuestAgent: r.GuestAgentPing(n.UID)}
	pid := r.PID(n.UID)
	if pid > 0 {
		if b, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid)); err == nil {
			f := strings.Fields(string(b))
			// fields 14/15 (1-based) are utime/stime in clock ticks (100/s on Linux x86)
			if len(f) > 14 {
				ut, _ := strconv.ParseUint(f[13], 10, 64)
				st, _ := strconv.ParseUint(f[14], 10, 64)
				total := ut + st
				now := time.Now()
				r.mu.Lock()
				if r.prevTick == nil {
					r.prevTick = map[string]prevSample{}
				}
				prev, ok := r.prevTick[n.UID]
				r.prevTick[n.UID] = prevSample{ticks: total, at: now}
				r.mu.Unlock()
				if ok {
					elapsed := now.Sub(prev.at).Seconds()
					if elapsed > 0 {
						const ticksPerSec = 100.0
						cpus := float64(runtime.NumCPU())
						if cpus < 1 {
							cpus = 1
						}
						tel.CPUPercent = float64(total-prev.ticks) / (elapsed * ticksPerSec * cpus) * 100
					}
				}
			}
		}
		if b, err := os.ReadFile(fmt.Sprintf("/proc/%d/status", pid)); err == nil {
			for _, ln := range strings.Split(string(b), "\n") {
				if strings.HasPrefix(ln, "VmRSS:") {
					f := strings.Fields(ln)
					if len(f) >= 2 {
						kb, _ := strconv.ParseUint(f[1], 10, 64)
						tel.RAMMB = kb / 1024
					}
				}
			}
		}
		tel.UptimeSec = time.Now().Unix() - r.StartTime(n.UID)
	}
	if sampleNet != nil {
		for _, p := range n.Ports {
			rx, tx := sampleNet(p.HostIf)
			tel.RxBytes += rx
			tel.TxBytes += tx
		}
	}
	return tel
}

func max(a, b int) int {
	if a > b {
		return a
	}
	return b
}
