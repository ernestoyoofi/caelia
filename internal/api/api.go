// Package api exposes the REST + WebSocket surface: auth, workspace CRUD,
// node lifecycle (desired vs observed state + reconciler), links/racks,
// archives, realtime events and serial TTY bridging.
package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/gofrs/uuid/v5"

	"github.com/ernestoyoofi/caelia/internal/archive"
	"github.com/ernestoyoofi/caelia/internal/auth"
	"github.com/ernestoyoofi/caelia/internal/hub"
	"github.com/ernestoyoofi/caelia/internal/network"
	"github.com/ernestoyoofi/caelia/internal/qemu"
	"github.com/ernestoyoofi/caelia/internal/store"
	"github.com/ernestoyoofi/caelia/internal/wizard"
)

type Server struct {
	Store    *store.Store
	Auth     *auth.Service
	Hub      *hub.Hub
	Runner   *qemu.Runner
	Archive  *archive.Manager
	DataDir  string
	BaseDir  string
	WebDir   string
	Addr     string
	StaticFS fs.FS // embedded Vite build (preferred over WebDir)

	mu           sync.Mutex
	nodeLocks    map[string]*sync.Mutex
	stopping     map[string]time.Time
	guestOff     map[string]bool
	watchCancel  map[string]context.CancelFunc
	flapCancel   map[string]context.CancelFunc
	exportMu     sync.Mutex // held during a frozen export
	exportActive bool
	ttyMu        sync.Mutex
	ttySessions  map[string]*ttySession
	carrierMu    sync.Mutex
	carrierState map[string]bool
	OnEvent      func(ev store.Event)
}

func NewServer(st *store.Store, a *auth.Service, h *hub.Hub, r *qemu.Runner, ar *archive.Manager, dataDir, webDir string) *Server {
	s := &Server{Store: st, Auth: a, Hub: h, Runner: r, Archive: ar, DataDir: dataDir, BaseDir: r.BaseDir, WebDir: webDir,
		nodeLocks: map[string]*sync.Mutex{}, stopping: map[string]time.Time{}, guestOff: map[string]bool{}, watchCancel: map[string]context.CancelFunc{}, flapCancel: map[string]context.CancelFunc{}, ttySessions: map[string]*ttySession{}, carrierState: map[string]bool{}}
	r.OnEvent = func(kind, uid, msg string) { s.Emit(kind, uid, msg) }
	return s
}

func (s *Server) Emit(kind, uid, msg string) {
	ev := s.Store.LogEvent(kind, uid, msg)
	b, _ := json.Marshal(map[string]any{"type": "event", "event": ev})
	s.Hub.Broadcast(b)
}

func (s *Server) nodeLock(uid string) *sync.Mutex {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, ok := s.nodeLocks[uid]
	if !ok {
		m = &sync.Mutex{}
		s.nodeLocks[uid] = m
	}
	return m
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{"error": msg})
}

func decode(r *http.Request, v any) error {
	defer r.Body.Close()
	return json.NewDecoder(r.Body).Decode(v)
}

func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		return strings.TrimSpace(strings.Split(xff, ",")[0])
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil {
		return host
	}
	return r.RemoteAddr
}

func (s *Server) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{"status": "ok", "time": time.Now().UTC().Format(time.RFC3339)})
	})
	mux.HandleFunc("GET /api/auth/setup/status", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{"needed": s.Auth.SetupNeeded()})
	})
	mux.HandleFunc("POST /api/auth/setup", s.handleSetup)
	mux.HandleFunc("POST /api/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/auth/logout", s.withAuth(s.handleLogout))
	mux.HandleFunc("GET /api/auth/me", s.withAuth(func(w http.ResponseWriter, r *http.Request, c *auth.Claims) {
		writeJSON(w, 200, map[string]any{"username": c.Username})
	}))
	mux.HandleFunc("GET /api/profiles", s.withAuthAny(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, store.Profiles)
	}))
	mux.HandleFunc("GET /api/workspace", s.withAuthAny(s.handleWorkspace))
	mux.HandleFunc("POST /api/nodes", s.withAuthAny(s.handleCreateNode))
	mux.HandleFunc("GET /api/nodes/{uid}", s.withAuthAny(func(w http.ResponseWriter, r *http.Request) {
		n, err := s.Store.GetNode(r.PathValue("uid"))
		if err != nil {
			writeErr(w, 404, "node not found")
			return
		}
		writeJSON(w, 200, n)
	}))
	mux.HandleFunc("PATCH /api/nodes/{uid}", s.withAuthAny(s.handlePatchNode))
	mux.HandleFunc("DELETE /api/nodes/{uid}", s.withAuthAny(s.handleDeleteNode))
	mux.HandleFunc("POST /api/nodes/{uid}/duplicate", s.withAuthAny(s.handleDuplicateNode))
	mux.HandleFunc("POST /api/nodes/{uid}/power", s.withAuthAny(s.handlePower))
	mux.HandleFunc("POST /api/nodes/{uid}/reset-disk", s.withAuthAny(s.handleResetDisk))
	mux.HandleFunc("GET /api/nodes/{uid}/disks", s.withAuthAny(s.handleListDisks))
	mux.HandleFunc("POST /api/nodes/{uid}/disks", s.withAuthAny(s.handleCreateDisk))
	mux.HandleFunc("POST /api/nodes/{uid}/cloudinit", s.withAuthAny(s.handleSaveCloudInit))
	mux.HandleFunc("DELETE /api/nodes/{uid}/cloudinit", s.withAuthAny(s.handleDeleteCloudInit))
	mux.HandleFunc("DELETE /api/nodes/{uid}/disks/{name}", s.withAuthAny(s.handleDeleteDisk))
	mux.HandleFunc("POST /api/nodes/{uid}/ports", s.withAuthAny(s.handleAddPort))
	mux.HandleFunc("POST /api/workspace/nodes/power", s.withAuthAny(s.handleBatchPower))
	mux.HandleFunc("POST /api/links", s.withAuthAny(s.handleCreateLink))
	mux.HandleFunc("PATCH /api/links/{id}", s.withAuthAny(s.handlePatchLink))
	mux.HandleFunc("DELETE /api/links/{id}", s.withAuthAny(s.handleDeleteLink))
	mux.HandleFunc("GET /api/links/{id}", s.withAuthAny(func(w http.ResponseWriter, r *http.Request) {
		ls, _ := s.Store.Links()
		for _, l := range ls {
			if l.ID == r.PathValue("id") {
				writeJSON(w, 200, l)
				return
			}
		}
		writeErr(w, 404, "link not found")
	}))
	mux.HandleFunc("POST /api/racks/group", s.withAuthAny(s.handleGroupRack))
	mux.HandleFunc("POST /api/racks/{id}/rename", s.withAuthAny(s.handleRenameRack))
	mux.HandleFunc("POST /api/racks/{id}/bounds", s.withAuthAny(s.handleRackBounds))
	mux.HandleFunc("POST /api/racks/{id}/ungroup", s.withAuthAny(s.handleUngroupRack))
	mux.HandleFunc("POST /api/shapes", s.withAuthAny(s.handleUpsertShape))
	mux.HandleFunc("DELETE /api/shapes/{id}", s.withAuthAny(func(w http.ResponseWriter, r *http.Request) {
		_ = s.Store.DeleteShape(r.PathValue("id"))
		s.Emit("shape_deleted", "", "shape removed")
		writeJSON(w, 200, map[string]any{"ok": true})
	}))
	mux.HandleFunc("GET /api/archives", s.withAuthAny(s.handleListArchives))
	mux.HandleFunc("POST /api/archive/export", s.withAuthAny(s.handleExport))
	mux.HandleFunc("POST /api/archive/import", s.withAuthAny(s.handleImport))
	mux.HandleFunc("GET /api/archives/{name}/download", s.withAuthAny(s.handleDownloadArchive))
	mux.HandleFunc("DELETE /api/archives/{name}", s.withAuthAny(s.handleDeleteArchive))
	mux.HandleFunc("GET /api/base-images", s.withAuthAny(s.handleListBaseImages))
	mux.HandleFunc("POST /api/base-images", s.withAuthAny(s.handleUploadBaseImage))
	mux.HandleFunc("DELETE /api/base-images/{name}", s.withAuthAny(s.handleDeleteBaseImage))
	mux.HandleFunc("GET /api/storage", s.withAuthAny(s.handleStorage))
	mux.HandleFunc("GET /api/wg/endpoint", s.withAuthAny(s.handleWGEndpoint))
	mux.HandleFunc("POST /api/wg/endpoint", s.withAuthAny(s.handleWGSetEndpoint))
	mux.HandleFunc("GET /api/wg/clients", s.withAuthAny(s.handleWGClients))
	mux.HandleFunc("GET /api/tailnet/status", s.withAuthAny(s.handleTailnetStatus))
	mux.HandleFunc("POST /api/wg/clients", s.withAuthAny(s.handleWGCreateClient))
	mux.HandleFunc("DELETE /api/wg/clients/{name}", s.withAuthAny(s.handleWGDeleteClient))
	mux.HandleFunc("GET /api/jobs/{id}", s.withAuthAny(func(w http.ResponseWriter, r *http.Request) {
		j, err := s.Store.Job(r.PathValue("id"))
		if err != nil {
			writeErr(w, 404, "job not found")
			return
		}
		writeJSON(w, 200, j)
	}))
	mux.HandleFunc("GET /api/events", s.withAuthAny(func(w http.ResponseWriter, r *http.Request) {
		limit := 100
		if v := r.URL.Query().Get("limit"); v != "" {
			if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 1000 {
				limit = n
			}
		}
		evs, _ := s.Store.Events(limit)
		writeJSON(w, 200, evs)
	}))
	mux.HandleFunc("GET /api/ws/events", s.withAuth(s.handleWSEvents))
	mux.HandleFunc("GET /api/ws/tty/{uid}", s.withAuthAny(s.handleWSTTY))

	// Static SPA: embedded Vite build first (single binary, no nginx),
	// falling back to the on-disk WebDir for `go run` development.
	if s.StaticFS != nil {
		fileServer := http.FileServer(http.FS(s.StaticFS))
		mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/api/") {
				writeErr(w, 404, "endpoint not found")
				return
			}
			p := strings.TrimPrefix(pathClean(r.URL.Path), "/")
			if p == "" {
				p = "index.html"
			}
			if fi, err := fs.Stat(s.StaticFS, p); err == nil && !fi.IsDir() {
				fileServer.ServeHTTP(w, r)
				return
			}
			r2 := r.Clone(r.Context())
			r2.URL.Path = "/index.html"
			fileServer.ServeHTTP(w, r2)
		})
	} else if s.WebDir != "" {
		if _, err := os.Stat(s.WebDir); err == nil {
			fs := http.FileServer(http.Dir(s.WebDir))
			mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
				if strings.HasPrefix(r.URL.Path, "/api/") {
					writeErr(w, 404, "endpoint not found")
					return
				}
				p := filepath.Join(s.WebDir, filepath.Clean(r.URL.Path))
				if fi, err := os.Stat(p); err == nil && !fi.IsDir() {
					fs.ServeHTTP(w, r)
					return
				}
				http.ServeFile(w, r, filepath.Join(s.WebDir, "index.html"))
			})
		}
	}
	return mux
}

type authCtxKey struct{}

func (s *Server) withAuth(h func(http.ResponseWriter, *http.Request, *auth.Claims)) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		c, ok := s.authenticate(w, r)
		if !ok {
			return
		}
		h(w, r, c)
	}
}

func (s *Server) withAuthAny(h func(http.ResponseWriter, *http.Request)) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authenticate(w, r); !ok {
			return
		}
		h(w, r)
	}
}

func (s *Server) authenticate(w http.ResponseWriter, r *http.Request) (*auth.Claims, bool) {
	var tok string
	if authz := r.Header.Get("Authorization"); strings.HasPrefix(authz, "Bearer ") {
		tok = strings.TrimPrefix(authz, "Bearer ")
	} else if c, err := r.Cookie("caelia_token"); err == nil {
		tok = c.Value
	} else if q := r.URL.Query().Get("token"); q != "" {
		// WebSocket can't set headers in browsers; token via query is accepted
		// only for ws paths (checked by caller prefix).
		if strings.HasPrefix(r.URL.Path, "/api/ws/") {
			tok = q
		}
	}
	if tok == "" {
		writeErr(w, 401, "not signed in")
		return nil, false
	}
	c, err := s.Auth.Parse(tok)
	if err != nil {
		writeErr(w, 401, err.Error())
		return nil, false
	}
	return c, true
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, 400, "invalid body")
		return
	}
	token, exp, err := s.Auth.Login(req.Username, req.Password, clientIP(r))
	if err == auth.ErrRateLimited {
		writeErr(w, 429, err.Error())
		return
	}
	if err != nil {
		writeErr(w, 401, err.Error())
		return
	}
	http.SetCookie(w, &http.Cookie{Name: "caelia_token", Value: token, Path: "/", HttpOnly: true,
		Expires: exp, SameSite: http.SameSiteLaxMode})
	writeJSON(w, 200, map[string]any{"token": token, "expires_at": exp.Format(time.RFC3339), "username": req.Username})
}

func (s *Server) handleSetup(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SetupKey string `json:"setup_key"`
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, 400, "invalid body")
		return
	}
	ip := clientIP(r)
	if s.Auth.RateLimited("__setup__", ip, time.Now().UTC()) {
		writeErr(w, 429, "terlalu banyak percobaan setup, coba lagi nanti")
		return
	}
	if err := s.Auth.Setup(req.Username, req.Password, req.SetupKey); err != nil {
		if err == auth.ErrSetupDone {
			writeErr(w, 409, err.Error())
			return
		}
		s.Store.RecordLoginAttempt("__setup__", ip)
		writeErr(w, 401, "wrong setup key or invalid data")
		return
	}
	s.Emit("setup_done", "", "first-run setup completed for user "+req.Username)
	token, exp, err := s.Auth.Login(req.Username, req.Password, ip)
	if err != nil {
		writeJSON(w, 201, map[string]any{"username": req.Username})
		return
	}
	http.SetCookie(w, &http.Cookie{Name: "caelia_token", Value: token, Path: "/", HttpOnly: true,
		Expires: exp, SameSite: http.SameSiteLaxMode})
	writeJSON(w, 201, map[string]any{"token": token, "expires_at": exp.Format(time.RFC3339), "username": req.Username})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request, c *auth.Claims) {
	_ = s.Auth.Logout(c.JTI)
	s.Hub.CloseByJTI(c.JTI)
	http.SetCookie(w, &http.Cookie{Name: "caelia_token", Value: "", Path: "/", MaxAge: -1, HttpOnly: true})
	writeJSON(w, 200, map[string]any{"ok": true})
}

// workspacePayload is the single source for both the REST workspace
// response and the initial WebSocket snapshot (must include profiles/host,
// otherwise realtime snapshots would strip them in the UI).
func mustLinks(s *Server) []store.Link {
	ls, _ := s.Store.Links()
	return ls
}

func (s *Server) workspacePayload() map[string]any {
	name := s.Store.Meta("workspace_name")
	if name == "" {
		name = "default"
	}
	doc, _ := s.Store.WorkspaceDoc(name)
	if doc == nil {
		doc = map[string]any{}
	}
	doc["profiles"] = store.Profiles
	netMode := s.Runner.NetMode
	if netMode == "" {
		netMode = "tap"
	}
	doc["host"] = map[string]any{
		"cpu_count":       hostCPU(),
		"qemu":            true,
		"kvm":             fileExists("/dev/kvm"),
		"networking":      fileExists("/dev/net/tun"),
		"networking_mode": netMode,
	}
	return doc
}

func (s *Server) handleWorkspace(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.workspacePayload())
}

func fileExists(p string) bool { _, err := os.Stat(p); return err == nil }

func pathClean(p string) string { return path.Clean("/" + p) }
func hostCPU() int {
	if n := strconv.Itoa(osNumCPU()); n != "" {
		v, _ := strconv.Atoi(n)
		return v
	}
	return 0
}
func osNumCPU() int { return runtime.NumCPU() }

// --- node creation ---

func randomMAC() string {
	b := make([]byte, 3)
	_, _ = rand.Read(b)
	return fmt.Sprintf("52:54:00:%02x:%02x:%02x", b[0], b[1], b[2])
}

func (s *Server) freshMAC() string { return s.freshMACPrefix("") }

func (s *Server) freshMACPrefix(prefix string) string {
	for i := 0; i < 100; i++ {
		m := randomMAC()
		if prefix != "" {
			m = prefix + m[8:]
		}
		if !s.Store.MACInUse(m) {
			return m
		}
	}
	m := randomMAC()
	if prefix != "" {
		m = prefix + m[8:]
	}
	return m
}

func (s *Server) nextNodeName(profileLabel string) string {
	nodes, _ := s.Store.Nodes()
	max := 0
	prefix := profileLabel + " - Node"
	for _, n := range nodes {
		if strings.HasPrefix(n.Name, prefix) {
			rest := strings.TrimPrefix(n.Name, prefix)
			if v, err := strconv.Atoi(rest); err == nil && v > max {
				max = v
			}
		}
	}
	return fmt.Sprintf("%s%d", prefix, max+1)
}

// hostCapacity returns the host CPU count and total RAM in MB. Node CPU/RAM
// requests may not exceed the machine they are being placed on.
func hostCapacity() (cpus int, ramMB int) {
	cpus = runtime.NumCPU()
	if b, err := os.ReadFile("/proc/meminfo"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			if strings.HasPrefix(line, "MemTotal:") {
				f := strings.Fields(line)
				if len(f) >= 2 {
					if kb, err := strconv.Atoi(f[1]); err == nil {
						ramMB = kb / 1024
					}
				}
				break
			}
		}
	}
	return cpus, ramMB
}

// validateResources enforces sane minimums only. Requests above host
// capacity are allowed to be created; the start path clamps them to the
// host with a warning (see clampResources).
// normalizeInterfaceCIDR stores segment addresses in interface form: an
// entered network address (10.0.0.0/30) becomes its first host (10.0.0.1/30).
func normalizeInterfaceCIDR(s string) (string, error) {
	ip, ipnet, err := net.ParseCIDR(strings.TrimSpace(s))
	if err != nil {
		return "", err
	}
	if ip.Equal(ipnet.IP) {
		gw := make(net.IP, len(ipnet.IP))
		copy(gw, ipnet.IP)
		gw[len(gw)-1]++
		ones, _ := ipnet.Mask.Size()
		return fmt.Sprintf("%s/%d", gw.String(), ones), nil
	}
	ones, _ := ipnet.Mask.Size()
	return fmt.Sprintf("%s/%d", ip.String(), ones), nil
}

func validateResources(cpu, ramMB int) error {
	if cpu < 1 {
		return fmt.Errorf("cpu must be at least 1")
	}
	if ramMB < 128 {
		return fmt.Errorf("ram_mb must be at least 128")
	}
	return nil
}

// clampResources adjusts requested CPU/RAM down to host capacity for this
// start and reports whether anything was clamped.
func clampResources(cpu, ramMB int) (effCPU, effRAM int, clamped bool) {
	hc, hr := hostCapacity()
	effCPU, effRAM = cpu, ramMB
	if hc > 0 && effCPU > hc {
		effCPU = hc
		clamped = true
	}
	if hr > 0 && effRAM > hr {
		effRAM = hr
		clamped = true
	}
	return effCPU, effRAM, clamped
}

var macPrefixRe = regexp.MustCompile(`^([0-9A-F]{2}:){2}[0-9A-F]{2}$`)

func generatedPortDef(kind string, i int) store.PortDef {
	switch kind {
	case "sfp":
		return store.PortDef{Label: fmt.Sprintf("sfp%d", i+1), Kind: "sfp", GuestIface: fmt.Sprintf("ether%d", i+1), Slot: "onboard", SpeedMbps: 1000}
	case "sfp+":
		return store.PortDef{Label: fmt.Sprintf("sfp%d", i+1), Kind: "sfp+", GuestIface: fmt.Sprintf("ether%d", i+1), Slot: "onboard", SpeedMbps: 10000}
	case "combo":
		return store.PortDef{Label: fmt.Sprintf("combo%d", i+1), Kind: "combo", GuestIface: fmt.Sprintf("ether%d", i+1), Slot: "onboard", SpeedMbps: 1000}
	default:
		return store.PortDef{Label: fmt.Sprintf("ethernet %d", i+1), Kind: "ethernet", GuestIface: fmt.Sprintf("eth%d", i), Slot: "onboard", SpeedMbps: 1000}
	}
}

type createNodeReq struct {
	Profile        string          `json:"profile"`
	Name           string          `json:"name,omitempty"`
	Image          string          `json:"image,omitempty"`
	Machine        string          `json:"machine,omitempty"`  // pc|q35 override
	Firmware       string          `json:"firmware,omitempty"` // bios|uefi override
	CPU            int             `json:"cpu,omitempty"`
	RAMMB          int             `json:"ram_mb,omitempty"`
	CustomQemuOpts string          `json:"custom_qemu_opts,omitempty"`
	MACPrefix      string          `json:"mac_prefix,omitempty"`
	PortCount      int             `json:"port_count,omitempty"` // custom nodes: generated ports
	PortKind       string          `json:"port_kind,omitempty"`  // ethernet|sfp|sfp+|combo
	SecureBoot     bool            `json:"secure_boot,omitempty"`
	Subnet         string          `json:"subnet,omitempty"`
	AuthKey        string          `json:"auth_key,omitempty"`
	Ports          []store.PortDef `json:"ports,omitempty"` // custom nodes only
	Position       *store.Position `json:"position,omitempty"`
	Wizard         *wizard.Config  `json:"wizard,omitempty"`
}

func (s *Server) handleCreateNode(w http.ResponseWriter, r *http.Request) {
	if s.exportBusy() {
		writeErr(w, 409, "export in progress (workspace frozen), wait until it finishes")
		return
	}
	var req createNodeReq
	if err := decode(r, &req); err != nil {
		writeErr(w, 400, "invalid body")
		return
	}
	prof, ok := store.ProfileByID(req.Profile)
	if !ok {
		writeErr(w, 400, "unknown profile: "+req.Profile)
		return
	}
	isCustom := prof.Type == "custom"
	if prof.Subtype == "cloud" || prof.Subtype == "expose" {
		if existing := s.findSegmentNode(prof.Subtype); existing != nil {
			writeErr(w, 409, fmt.Sprintf("only one %s node is allowed per workspace (already have %s)", prof.Subtype, existing.Name))
			return
		}
	}
	if req.Subnet != "" {
		normalized, err := normalizeInterfaceCIDR(req.Subnet)
		if err != nil {
			writeErr(w, 400, "interface IP must look like 10.0.0.1/30 (address/prefix)")
			return
		}
		req.Subnet = normalized
	}
	if err := qemu.ValidateCustomOpts(req.CustomQemuOpts, isCustom); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	macPrefix := strings.ToUpper(strings.TrimSpace(req.MACPrefix))
	if macPrefix != "" && !macPrefixRe.MatchString(macPrefix) {
		writeErr(w, 400, "mac_prefix must look like 52:54:00 (three hex octets)")
		return
	}
	if req.PortCount < 0 || req.PortCount > 16 {
		writeErr(w, 400, "port_count must be between 0 and 16")
		return
	}
	portKind := req.PortKind
	if portKind == "" {
		portKind = "ethernet"
	}
	switch portKind {
	case "ethernet", "sfp", "sfp+", "combo":
	default:
		writeErr(w, 400, "port_kind must be ethernet, sfp, sfp+, or combo")
		return
	}
	uid := uuid.Must(uuid.NewV7()).String()
	short := shortHash(uid)
	n := &store.Node{
		UID: uid, Type: prof.Type, Subtype: prof.Subtype, Profile: prof.ID, ProfileVersion: "builtin-1",
		Image: prof.Image, Firmware: prof.Firmware, Machine: prof.Machine, NICModel: prof.NICModel,
		CPU: prof.CPU, RAMMB: prof.RAMMB, Locked: prof.Locked, CustomQemuOpts: req.CustomQemuOpts,
		MACPrefix: macPrefix, SecureBoot: req.SecureBoot, Subnet: req.Subnet,
		DesiredPower: "off", ObservedState: "created", Power: "on", BootPriority: "disk",
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	if req.Image != "" {
		n.Image = req.Image
	}
	if req.Machine != "" {
		if req.Machine != "pc" && req.Machine != "q35" {
			writeErr(w, 400, "machine must be pc or q35")
			return
		}
		n.Machine = req.Machine
	}
	if req.Firmware != "" {
		if req.Firmware != "bios" && req.Firmware != "uefi" {
			writeErr(w, 400, "firmware must be bios or uefi")
			return
		}
		n.Firmware = req.Firmware
	}
	if !prof.Locked {
		if req.CPU > 0 {
			n.CPU = req.CPU
		}
		if req.RAMMB > 0 {
			n.RAMMB = req.RAMMB
		}
	}
	if req.Position != nil {
		n.Position = *req.Position
	} else {
		nodes, _ := s.Store.Nodes()
		n.Position = store.Position{X: float64(len(nodes)*40 + 120), Y: float64(len(nodes)*30 + 100)}
	}
	name := req.Name
	if name == "" {
		name = s.nextNodeName(prof.Label)
		// shorten label for known long profiles
		name = strings.Replace(name, "Managed Switch (OpenWrt, 5 port) - Node", "ManagedSwitch - Node", 1)
		name = strings.Replace(name, "Unmanaged Switch (Bridge, 4 port) - Node", "UnmanagedSwitch - Node", 1)
		name = strings.Replace(name, "HTB Media Converter - Node", "HTB - Node", 1)
	}
	n.Name = name
	// display name uses short profile label portion before " ("
	_ = short

	defs := prof.Ports
	if isCustom && len(req.Ports) > 0 {
		defs = req.Ports
	}
	if isCustom && len(defs) == 0 && req.PortCount > 0 {
		for i := 0; i < req.PortCount; i++ {
			defs = append(defs, generatedPortDef(portKind, i))
		}
	}
	slotIdx := map[string]int{}
	for i, d := range defs {
		slot := d.Slot
		if slot == "" {
			slot = "onboard"
		}
		ourIdx := slotIdx[slot]
		slotIdx[slot]++
		mac := ""
		hostIf := ""
		if store.IsVM(n) {
			mac = s.freshMACPrefix(macPrefix)
			hostIf = fmt.Sprintf("tap-%s-p%d", short, i)
		}
		n.Ports = append(n.Ports, store.Port{
			PortID: fmt.Sprintf("p%d", i), Label: d.Label, Kind: d.Kind, GuestIface: d.GuestIface,
			PCIAddr: fmt.Sprintf("0x%x", store.PCIBase(slot)+ourIdx), MAC: mac, HostIf: hostIf, Slot: slot,
			SpeedMbps: d.SpeedMbps,
		})
	}
	if prof.Type == "passive" {
		n.MediaProfile = "cat6-1g"
		if prof.Subtype == "htb" {
			n.MediaProfile = "sfp-1g"
		}
	}
	if store.IsVM(n) {
		if err := validateResources(n.CPU, n.RAMMB); err != nil {
			writeErr(w, 400, err.Error())
			return
		}
	}
	if err := s.Store.CreateNode(n); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	if prof.Subtype == "tailnet" && strings.TrimSpace(req.AuthKey) != "" {
		_ = s.Store.SetMeta("tailnet_key:"+uid, strings.TrimSpace(req.AuthKey))
		go s.applyTailscale(context.Background(), n)
	}
	if req.Wizard != nil && prof.Type == "compute" {
		outDir := filepath.Join(s.DataDir, "nodes", uid, "configdrive-src")
		iso, err := wizard.Generate(n, *req.Wizard, outDir)
		if err != nil {
			s.Emit("wizard_error", uid, err.Error())
		} else if iso == "" {
			s.Emit("wizard_error", uid, "xorrisofs is not available on the host; the config drive was not packed as an ISO")
		} else {
			s.Emit("wizard_ok", uid, "config drive created for "+n.Name)
		}
	}
	s.Emit("node_created", uid, fmt.Sprintf("%s (%s) created", n.Name, n.Profile))
	writeJSON(w, 201, n)
}

func (s *Server) handlePatchNode(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	n, err := s.Store.GetNode(uid)
	if err != nil {
		writeErr(w, 404, "node not found")
		return
	}
	var req struct {
		Name           *string          `json:"name,omitempty"`
		Position       *store.Position  `json:"position,omitempty"`
		Image          *string          `json:"image,omitempty"`
		CPU            *int             `json:"cpu,omitempty"`
		RAMMB          *int             `json:"ram_mb,omitempty"`
		CustomQemuOpts *string          `json:"custom_qemu_opts,omitempty"`
		Power          *string          `json:"power,omitempty"` // passive on|off
		MediaProfile   *string          `json:"media_profile,omitempty"`
		BootPriority   *string          `json:"boot_priority,omitempty"`
		UnmountedDisks *[]string        `json:"unmounted_disks,omitempty"`
		MACPrefix      *string          `json:"mac_prefix,omitempty"`
		Subnet         *string          `json:"subnet,omitempty"`
		SecureBoot     *bool            `json:"secure_boot,omitempty"`
		RackID         *string          `json:"rack_id,omitempty"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, 400, "invalid body")
		return
	}
	if n.Locked && n.Type != "compute" && (req.CPU != nil || req.RAMMB != nil) {
		writeErr(w, 409, "hardware profile is locked: CPU/RAM follow the profile template (compute nodes may upgrade CPU/RAM)")
		return
	}
	if req.CPU != nil || req.RAMMB != nil {
		cpu, ram := n.CPU, n.RAMMB
		if req.CPU != nil { cpu = *req.CPU }
		if req.RAMMB != nil { ram = *req.RAMMB }
		if err := validateResources(cpu, ram); err != nil {
			writeErr(w, 400, err.Error())
			return
		}
	}
	if req.CustomQemuOpts != nil {
		if err := qemu.ValidateCustomOpts(*req.CustomQemuOpts, n.Type == "custom"); err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		n.CustomQemuOpts = *req.CustomQemuOpts
	}
	if req.Name != nil {
		n.Name = *req.Name
	}
	if req.Position != nil {
		n.Position = *req.Position
	}
	if req.Image != nil {
		n.Image = *req.Image
	}
	if req.CPU != nil {
		n.CPU = *req.CPU
	}
	if req.RAMMB != nil {
		n.RAMMB = *req.RAMMB
	}
	if req.MediaProfile != nil {
		n.MediaProfile = *req.MediaProfile
	}
	if req.BootPriority != nil {
		switch *req.BootPriority {
		case "disk", "cd", "network", "menu":
			n.BootPriority = *req.BootPriority
		default:
			writeErr(w, 400, "boot_priority must be disk, cd, network, or menu")
			return
		}
	}
	if req.RackID != nil {
		n.RackID = *req.RackID
	}
	if req.UnmountedDisks != nil {
		n.UnmountedDisks = *req.UnmountedDisks
	}
	if req.MACPrefix != nil {
		mp := strings.ToUpper(strings.TrimSpace(*req.MACPrefix))
		if mp != "" && !macPrefixRe.MatchString(mp) {
			writeErr(w, 400, "mac_prefix must look like 52:54:00 (three hex octets)")
			return
		}
		n.MACPrefix = mp
	}
	if req.SecureBoot != nil {
		n.SecureBoot = *req.SecureBoot
	}
	subnetChanged := false
	if req.Subnet != nil {
		normalized, err := normalizeInterfaceCIDR(*req.Subnet)
		if err != nil {
			writeErr(w, 400, "interface IP must look like 10.0.0.1/30 (address/prefix)")
			return
		}
		if normalized != n.Subnet {
			n.Subnet = normalized
			subnetChanged = true
		}
	}
	if req.Power != nil && store.IsPassive(n) {
		n.Power = *req.Power
		s.Emit("passive_power", uid, fmt.Sprintf("%s power %s", n.Name, n.Power))
	}
	if err := s.Store.SaveNode(n); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	onlyPosition := req.Name == nil && req.Image == nil && req.CPU == nil && req.RAMMB == nil && req.CustomQemuOpts == nil && req.Power == nil && req.MediaProfile == nil && req.RackID == nil && req.BootPriority == nil && req.UnmountedDisks == nil && req.MACPrefix == nil && req.SecureBoot == nil && req.Subnet == nil
	if onlyPosition {
		s.Emit("node_moved", uid, n.Name+" moved")
	} else {
		if subnetChanged && store.IsSegmentNode(n) && n.ObservedState == "running" {
		go func() { _ = s.applySegment(r.Context(), n) }()
		s.Emit("segment_updated", uid, n.Name+": interface IP changed to "+n.Subnet)
	}
	s.Emit("node_updated", uid, n.Name+" edited")
	}
	writeJSON(w, 200, n)
}

func (s *Server) handleDeleteNode(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	n, err := s.Store.GetNode(uid)
	if err != nil {
		writeErr(w, 404, "node not found")
		return
	}
	// A node may only be deleted once it is really off. Checking the live
	// QEMU process (not just the stored state) also covers stale states
	// such as paused or crashed-but-still-alive processes.
	if store.IsVM(n) && s.Runner.Alive(uid) {
		writeErr(w, 409, fmt.Sprintf("node is still running (QEMU pid %d); shut it down before deleting", s.Runner.PID(uid)))
		return
	}
	if n.ObservedState == "running" || n.ObservedState == "starting" || n.ObservedState == "paused" {
		writeErr(w, 409, "node is still on; shut it down before deleting")
		return
	}
	lock := s.nodeLock(uid)
	lock.Lock()
	defer lock.Unlock()
	ctx := context.Background()
	// cleanup host networking owned by this node only
	for _, p := range n.Ports {
		if p.HostIf != "" {
			_ = network.DeleteLink(ctx, p.HostIf)
		}
	}
	if store.IsBridgeSwitch(n) {
		_ = network.DeleteLink(ctx, network.BridgeNameForLink(shortUID(uid)))
	}
	_ = os.RemoveAll(filepath.Join(s.DataDir, "nodes", uid))
	_ = os.RemoveAll(filepath.Join(s.Runner.RuntimeDir, uid))
	if err := s.Store.DeleteNode(uid); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	s.Emit("node_deleted", uid, n.Name+" deleted")
	writeJSON(w, 200, map[string]any{"ok": true, "uid": uid})
}

// shortHash derives a stable 8-hex-char tag from a full identifier string.
// Never derive tags from UUIDv7 prefixes: those encode the timestamp, so
// nodes/links created in the same millisecond would collide.
func shortHash(s string) string {
	h := fnv.New32a()
	_, _ = h.Write([]byte(s))
	return fmt.Sprintf("%08x", h.Sum32())
}

func shortUID(uid string) string {
	return shortHash(uid)
}

func (s *Server) handleDuplicateNode(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	orig, err := s.Store.GetNode(uid)
	if err != nil {
		writeErr(w, 404, "node not found")
		return
	}
	clone := *orig // shallow copy; slices rebuilt below
	clone.UID = uuid.Must(uuid.NewV7()).String()
	clone.DesiredPower = "off"
	clone.ObservedState = "created"
	clone.RestartAttempts = 0
	clone.PID = 0
	clone.Name = s.nextNodeName(profileShortName(orig))
	clone.Position.X += 40
	clone.Position.Y += 40
	clone.Ports = nil
	short := shortUID(clone.UID)
	for i, p := range orig.Ports {
		np := p
		if store.IsVM(orig) {
			np.MAC = s.freshMAC()
			np.HostIf = fmt.Sprintf("tap-%s-p%d", short, i)
		}
		clone.Ports = append(clone.Ports, np)
	}
	if err := s.Store.CreateNode(&clone); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	s.Emit("node_duplicated", clone.UID, fmt.Sprintf("%s duplicated from %s", clone.Name, orig.Name))
	writeJSON(w, 201, &clone)
}

func profileShortName(n *store.Node) string {
	if p, ok := store.ProfileByID(n.Profile); ok {
		return p.Label
	}
	return n.Profile
}

func (s *Server) handleResetDisk(w http.ResponseWriter, r *http.Request) {
	if s.exportBusy() {
		writeErr(w, 409, "export in progress")
		return
	}
	uid := r.PathValue("uid")
	n, err := s.Store.GetNode(uid)
	if err != nil {
		writeErr(w, 404, "node not found")
		return
	}
	if store.IsVM(n) && (n.ObservedState == "running" || n.ObservedState == "starting") {
		writeErr(w, 409, "shut the node down before resetting the disk")
		return
	}
	if err := s.Runner.ResetDisk(n); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	s.Emit("disk_reset", uid, "overlay "+n.Name+" recreated from the base image")
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (s *Server) handleAddPort(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	n, err := s.Store.GetNode(uid)
	if err != nil {
		writeErr(w, 404, "node not found")
		return
	}
	var req struct {
		Slot string `json:"slot"` // pcie_nic|flexible_module|custom
	}
	if err := decode(r, &req); err != nil || req.Slot == "" {
		writeErr(w, 400, "slot is required")
		return
	}
	if n.Locked && n.Type != "custom" {
		prof, _ := store.ProfileByID(n.Profile)
		if prof == nil || !prof.AddablePCIE {
			writeErr(w, 409, "locked profile cannot add ports; create a node of another type")
			return
		}
	}
	lock := s.nodeLock(uid)
	lock.Lock()
	defer lock.Unlock()
	if n.ObservedState == "running" || n.ObservedState == "starting" {
		writeErr(w, 409, "shut the node down before adding a NIC")
		return
	}
	idx := len(n.Ports)
	countSlot := 0
	for _, p := range n.Ports {
		if p.Slot == req.Slot {
			countSlot++
		}
	}
	label := "ethernet " + strconv.Itoa(idx+1)
	guest := "eth" + strconv.Itoa(idx)
	if n.Type == "router" {
		label = "ether" + strconv.Itoa(idx+1)
		guest = "ether" + strconv.Itoa(idx+1)
	}
	np := store.Port{
		PortID: fmt.Sprintf("p%d", idx), Label: label, Kind: "ethernet", GuestIface: guest,
		PCIAddr: fmt.Sprintf("0x%x", store.PCIBase(req.Slot)+countSlot), MAC: s.freshMACPrefix(n.MACPrefix),
		HostIf: fmt.Sprintf("tap-%s-p%d", shortUID(uid), idx), Slot: req.Slot, SpeedMbps: 1000,
	}
	n.Ports = append(n.Ports, np)
	if err := s.Store.SaveNode(n); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	s.Emit("port_added", uid, fmt.Sprintf("%s added port %s (%s)", n.Name, np.Label, req.Slot))
	writeJSON(w, 201, np)
}

type powerReq struct {
	Action         string   `json:"action"` // start|shutdown|force_off
	BypassTask     bool     `json:"bypass_task_rules,omitempty"`
	BypassLock     bool     `json:"bypass_lock_rules,omitempty"`
	UIDs           []string `json:"uids,omitempty"`
}

func (s *Server) exportBusy() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.exportActive
}

// exportLockHeld reports whether an export freeze is in progress, using a
// non-blocking probe of the export mutex through a counter in meta.
func (s *Server) tryHoldExport() bool {
	return s.exportMu.TryLock()
}

func (s *Server) handlePower(w http.ResponseWriter, r *http.Request) {
	var req powerReq
	if err := decode(r, &req); err != nil {
		writeErr(w, 400, "invalid body")
		return
	}
	uid := r.PathValue("uid")
	if err := s.Power(uid, req.Action, true); err != nil {
		writeErr(w, 409, err.Error())
		return
	}
	n, _ := s.Store.GetNode(uid)
	writeJSON(w, 200, n)
}

func (s *Server) handleBatchPower(w http.ResponseWriter, r *http.Request) {
	var req powerReq
	if err := decode(r, &req); err != nil {
		writeErr(w, 400, "invalid body")
		return
	}
	results := []map[string]any{}
	for _, uid := range req.UIDs {
		err := s.Power(uid, req.Action, true)
		res := map[string]any{"uid": uid, "ok": err == nil}
		if err != nil {
			res["error"] = err.Error()
		}
		results = append(results, res)
	}
	writeJSON(w, 200, map[string]any{"results": results})
}

// Power executes a lifecycle action. manual=true resets the auto-restart
// counter (user clicking Start).
func (s *Server) Power(uid, action string, manual bool) error {
	lock := s.nodeLock(uid)
	if !lock.TryLock() {
		return fmt.Errorf("node is busy running another operation (task lock)")
	}
	defer lock.Unlock()
	n, err := s.Store.GetNode(uid)
	if err != nil {
		return fmt.Errorf("node not found")
	}
	ctx := context.Background()
	switch action {
	case "pause":
		if !store.IsVM(n) {
			return fmt.Errorf("pause is only available for VMs")
		}
		if err := s.Runner.Freeze(uid); err != nil {
			return err
		}
		n.ObservedState = "paused"
		_ = s.Store.SaveNode(n)
		s.Emit("node_paused", uid, n.Name+" paused (QMP stop)")
		return nil
	case "resume":
		if !store.IsVM(n) {
			return fmt.Errorf("resume is only available for VMs")
		}
		if err := s.Runner.Unfreeze(uid); err != nil {
			return err
		}
		n.ObservedState = "running"
		_ = s.Store.SaveNode(n)
		s.Emit("node_resumed", uid, n.Name+" resumed (QMP cont)")
		return nil
	case "start":
		if manual {
			n.RestartAttempts = 0
		}
		n.DesiredPower = "on"
		_ = s.Store.SaveNode(n)
		return s.startNodeLocked(ctx, n, manual)
	case "shutdown":
		n.DesiredPower = "off"
		s.mu.Lock()
		s.stopping[uid] = time.Now().Add(15 * time.Second)
		s.mu.Unlock()
		_ = s.Store.SaveNode(n)
		return s.stopNodeLocked(ctx, n, false)
	case "force_off":
		n.DesiredPower = "off"
		s.mu.Lock()
		s.stopping[uid] = time.Now().Add(15 * time.Second)
		s.mu.Unlock()
		_ = s.Store.SaveNode(n)
		return s.stopNodeLocked(ctx, n, true)
	default:
		return fmt.Errorf("unknown action: %s", action)
	}
}

func (s *Server) startNodeLocked(ctx context.Context, n *store.Node, manual bool) error {
	if store.IsPassive(n) {
		if store.IsSegmentNode(n) {
			if _, err := s.activateSegment(ctx, n); err != nil {
				n.ObservedState = "error"
				_ = s.Store.SaveNode(n)
				s.Emit("node_error", n.UID, n.Name+": "+err.Error())
				return err
			}
			s.Emit("node_running", n.UID, n.Name+" (passive) on")
			return nil
		}
		n.Power = "on"
		n.ObservedState = "running"
		_ = s.Store.SaveNode(n)
		s.Emit("node_running", n.UID, n.Name+" (passive) on")
		return nil
	}
	if store.IsBridgeSwitch(n) {
		if s.Runner.NetMode == "socket" {
			n.ObservedState = "running"
			_ = s.Store.SaveNode(n)
			s.Emit("node_running", n.UID, n.Name+" active (socket/multicast fallback, no host bridge)")
			return nil
		}
		br := network.BridgeNameForLink(shortUID(n.UID))
		if err := network.EnsureBridge(ctx, br); err != nil {
			n.ObservedState = "error"
			_ = s.Store.SaveNode(n)
			return err
		}
		for _, p := range n.Ports {
			_ = network.EnsureTap(ctx, p.HostIf)
			_ = network.BridgeAdd(ctx, br, p.HostIf)
		}
		n.ObservedState = "running"
		_ = s.Store.SaveNode(n)
		s.Emit("node_running", n.UID, n.Name+" bridge active")
		return nil
	}
	n.ObservedState = "starting"
	_ = s.Store.SaveNode(n)
	if s.Runner.NetMode == "tap" && len(n.Ports) > 0 && !fileExists("/dev/net/tun") {
		err := fmt.Errorf("host networking is unavailable: /dev/net/tun not found (run the server with the tun device and NET_ADMIN capability, e.g. Docker --device=/dev/net/tun --cap-add=NET_ADMIN)")
		n.ObservedState = "error"
		_ = s.Store.SaveNode(n)
		s.Emit("node_error", n.UID, n.Name+": "+err.Error())
		return err
	}
	if s.Runner.NetMode == "socket" {
		s.Emit("net_fallback", n.UID, n.Name+": socket/multicast networking fallback active (no /dev/net/tun on host). Performance may be lower and tc impairment, passive media, WireGuard bridge, and NAT uplink are unavailable.")
	}
	if err := s.ensureNetworking(ctx, n); err != nil {
		n.ObservedState = "error"
		_ = s.Store.SaveNode(n)
		s.Emit("node_error", n.UID, n.Name+": "+err.Error())
		return err
	}
	configDrive := ""
	iso := filepath.Join(s.DataDir, "nodes", n.UID, "configdrive-src", "configdrive.iso")
	if _, err := os.Stat(iso); err == nil {
		configDrive = iso
	}
	effCPU, effRAM, clamped := clampResources(n.CPU, n.RAMMB)
	if clamped {
		hc, hr := hostCapacity()
		s.Emit("spec_adjusted", n.UID, fmt.Sprintf("%s: requested %d vCPU / %d MB exceeds host capacity (%d vCPU / %d MB); starting with clamped specs", n.Name, n.CPU, n.RAMMB, hc, hr))
	}
	effNode := *n
	effNode.CPU = effCPU
	effNode.RAMMB = effRAM
	opts := qemu.StartOptions{ConfigDrive: configDrive, ExtraDisks: s.mountedExtraDisks(n)}
	if s.Runner.NetMode == "socket" {
		opts.NetdevOverride = s.socketNetdevPlan(n)
	}
	if ciPath := filepath.Join(s.DataDir, "nodes", n.UID, "cloudinit.iso"); fileExists(ciPath) {
		opts.CloudInitPath = ciPath
	}
	if strings.HasSuffix(strings.ToLower(n.Image), ".iso") {
		isoPath := filepath.Join(s.BaseDir, n.Image)
		if abs, err := filepath.Abs(isoPath); err == nil {
			isoPath = abs
		}
		opts.ISOPath = isoPath
	}
	if err := s.Runner.Start(ctx, &effNode, opts); err != nil {
		n.ObservedState = "error"
		_ = s.Store.SaveNode(n)
		s.Emit("node_error", n.UID, n.Name+": "+err.Error())
		return err
	}
	n.PID = s.Runner.PID(n.UID)
	n.ObservedState = "running"
	_ = s.Store.SaveNode(n)
	s.mu.Lock()
	delete(s.guestOff, n.UID)
	s.mu.Unlock()
	s.startQMPWatch(n.UID)
	s.Emit("node_running", n.UID, n.Name+" running (pid "+strconv.Itoa(n.PID)+")")
	return nil
}

func (s *Server) stopNodeLocked(ctx context.Context, n *store.Node, force bool) error {
	defer func() {
		// Keep a tombstone for a few seconds: the crash watcher must not
		// mistake a user force-off (whose QEMU exit lands after this
		// returns) for an unexpected crash.
		s.mu.Lock()
		s.stopping[n.UID] = time.Now().Add(15 * time.Second)
		s.mu.Unlock()
	}()
	if store.IsPassive(n) {
		if store.IsSegmentNode(n) {
			s.teardownSegment(ctx, n)
		}
		n.Power = "off"
		n.ObservedState = "stopped"
		_ = s.Store.SaveNode(n)
		s.Emit("node_stopped", n.UID, n.Name+" (passive) powered off")
		return nil
	}
	if store.IsBridgeSwitch(n) {
		_ = network.SetLinkUp(ctx, network.BridgeNameForLink(shortUID(n.UID)), false)
		n.ObservedState = "stopped"
		_ = s.Store.SaveNode(n)
		s.Emit("node_stopped", n.UID, n.Name+" bridge stopped")
		return nil
	}
	n.ObservedState = "stopping"
	_ = s.Store.SaveNode(n)
	var err error
	if force {
		err = s.Runner.ForceQuit(n.UID)
	} else {
		err = s.Runner.PowerDown(n.UID, 30*time.Second)
		if err != nil {
			_ = s.Runner.ForceQuit(n.UID)
		}
	}
	n.PID = 0
	n.ObservedState = "stopped"
	_ = s.Store.SaveNode(n)
	s.Emit("node_stopped", n.UID, n.Name+" stopped")
	return err
}

// ensureNetworking creates taps + per-link bridges for a VM node's ports.
// socketNetdevPlan builds per-port QEMU socket netdevs for fallback mode:
// each cable/switch segment becomes a multicast group, unlinked ports get
// user-mode networking so the guest interface still exists.
func (s *Server) socketNetdevPlan(n *store.Node) map[string]string {
	links, _ := s.Store.Links()
	linkByPort := map[string]store.Link{}
	for _, l := range links {
		if l.Source.NodeID == n.UID {
			linkByPort[l.Source.PortID] = l
		}
		if l.Target.NodeID == n.UID {
			linkByPort[l.Target.PortID] = l
		}
	}
	plan := map[string]string{}
	for i, p := range n.Ports {
		id := fmt.Sprintf("net%d", i)
		l, linked := linkByPort[p.PortID]
		if !linked {
			plan[p.PortID] = "user,id=" + id
			continue
		}
		otherID := l.Target.NodeID
		if otherID == n.UID {
			otherID = l.Source.NodeID
		}
		segment := "link:" + l.ID
		if other, err := s.Store.GetNode(otherID); err == nil && store.IsBridgeSwitch(other) {
			segment = "switch:" + other.UID
		}
		group, port := multicastFor(segment)
		plan[p.PortID] = fmt.Sprintf("socket,id=%s,mcast=%s:%d,localaddr=127.0.0.1", id, group, port)
	}
	return plan
}

// multicastFor derives a deterministic multicast group:port for a segment.
func multicastFor(segment string) (string, int) {
	h := fnv.New32a()
	_, _ = h.Write([]byte(segment))
	v := h.Sum32()
	group := fmt.Sprintf("239.%d.%d.%d", (v>>16)&0xff, (v>>8)&0xff, v&0xff)
	port := 20000 + int(v%20000)
	return group, port
}

func (s *Server) ensureNetworking(ctx context.Context, n *store.Node) error {
	if s.Runner.NetMode == "socket" {
		return nil // segment wiring lives in the QEMU socket netdevs
	}
	links, _ := s.Store.Links()
	linkByPort := map[string]store.Link{}
	for _, l := range links {
		if l.Source.NodeID == n.UID {
			linkByPort[l.Source.PortID] = l
		}
		if l.Target.NodeID == n.UID {
			linkByPort[l.Target.PortID] = l
		}
	}
	for _, p := range n.Ports {
		if p.HostIf == "" {
			continue
		}
		if err := network.EnsureTap(ctx, p.HostIf); err != nil {
			return err
		}
		network.DisableOffloads(ctx, p.HostIf)
		l, linked := linkByPort[p.PortID]
		if !linked {
			// No cable: the guest NIC must report no carrier (no "R").
			_ = network.SetLinkUp(ctx, p.HostIf, false)
			continue
		}
		br, err := s.bridgeForLink(ctx, l, n.UID, p.PortID)
		if err != nil {
			return err
		}
		if br != "" {
			if err := network.BridgeAdd(ctx, br, p.HostIf); err != nil {
				return err
			}
			_ = network.ApplyImpairment(ctx, p.HostIf, mediaRate(l), l.Media.DelayMs, effectiveLoss(l), 0)
		}
	}
	return nil
}

func mediaRate(l store.Link) int {
	if l.Media.RateMbps > 0 {
		return l.Media.RateMbps
	}
	return 0
}

// effectiveLoss maps attenuation margin to packet loss: margin <=0 => LOS
// handled by flapper; small positive margin yields proportional loss.
func effectiveLoss(l store.Link) float64 {
	if l.Media.LossPct > 0 {
		return l.Media.LossPct
	}
	margin := l.Media.RxDbmMargin()
	switch {
	case margin < 0:
		return 100
	case margin < 1:
		return 25
	case margin < 3:
		return 5
	default:
		return 0
	}
}

// bridgeForLink returns the host bridge a tap should join for this link end:
// the unmanaged-switch bridge if the *other* end is a bridge switch,
// otherwise the per-link PtP bridge. Creates the bridge (and the switch
// bridge) if needed.
func (s *Server) bridgeForLink(ctx context.Context, l store.Link, thisUID, thisPort string) (string, error) {
	otherUID := l.Target.NodeID
	if l.Target.NodeID == thisUID {
		otherUID = l.Source.NodeID
	}
	other, err := s.Store.GetNode(otherUID)
	if err == nil && store.IsSegmentNode(other) {
		// Attaching a VM activates the whole segment (IP + NAT/WG), not
		// just the local bridge address.
		return s.activateSegment(ctx, other)
	}
	if err == nil && store.IsBridgeSwitch(other) {
		br := network.BridgeNameForLink(shortUID(otherUID))
		if err := network.EnsureBridge(ctx, br); err != nil {
			return "", err
		}
		return br, nil
	}
	br := network.BridgeNameForLink(l.ID)
	if err := network.EnsureBridge(ctx, br); err != nil {
		return "", err
	}
	return br, nil
}

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}


// startQMPWatch subscribes to QMP events for a VM so a guest-initiated
// poweroff (for example typing `poweroff` in its TTY) is recognised as a
// normal shutdown instead of a crash that the reconciler would restart.
func (s *Server) startQMPWatch(uid string) {
	s.mu.Lock()
	if _, ok := s.watchCancel[uid]; ok {
		s.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.watchCancel[uid] = cancel
	s.mu.Unlock()
	go func() {
		defer func() {
			s.mu.Lock()
			delete(s.watchCancel, uid)
			s.mu.Unlock()
		}()
		_ = ctx
		_ = s.Runner.EnsureSession(uid, func(guest bool) {
			if !guest {
				return
			}
			s.mu.Lock()
			s.guestOff[uid] = true
			s.mu.Unlock()
			lock := s.nodeLock(uid)
			if !lock.TryLock() {
				return
			}
			defer lock.Unlock()
			n, err := s.Store.GetNode(uid)
			if err != nil {
				return
			}
			if n.ObservedState != "running" && n.ObservedState != "paused" {
				return
			}
			n.DesiredPower = "off"
			n.ObservedState = "stopped"
			n.PID = 0
			_ = s.Store.SaveNode(n)
			s.Emit("node_stopped", uid, n.Name+" powered off from inside the guest")
		})
	}()
}

func (s *Server) stopQMPWatch(uid string) {
	s.mu.Lock()
	cancel, ok := s.watchCancel[uid]
	s.mu.Unlock()
	if ok {
		cancel()
	}
}

// Reconcile adopts still-running QEMUs after a backend restart and retries
// desired-on nodes at most twice; manual Start resets the counter.
func (s *Server) Reconcile(ctx context.Context) {
	nodes, _ := s.Store.Nodes()
	runningVMs := map[string]bool{}
	for i := range nodes {
		n := nodes[i]
		if !store.IsVM(&n) {
			continue
		}
		if pid := s.Runner.PID(n.UID); pid > 0 {
			runningVMs[n.UID] = true
			n.PID = pid
			n.ObservedState = "running"
			_ = s.Store.SaveNode(&n)
			s.startQMPWatch(n.UID)
			s.Emit("reconciled", n.UID, n.Name+" adopted as running (backend recovered, QEMU stayed alive)")
			continue
		}
		if n.DesiredPower != "on" {
			n.ObservedState = "stopped"
			_ = s.Store.SaveNode(&n)
			continue
		}
		if n.RestartAttempts >= 1 {
			n.ObservedState = "crashed"
			_ = s.Store.SaveNode(&n)
			s.Emit("node_crashed", n.UID, n.Name+" failed to start after 1 automatic attempt; press Start manually after fixing the configuration")
			continue
		}
		n.RestartAttempts++
		_ = s.Store.SaveNode(&n)
		lock := s.nodeLock(n.UID)
		if lock.TryLock() {
			err := s.startNodeLocked(ctx, &n, false)
			lock.Unlock()
			if err != nil {
				s.Emit("auto_restart_failed", n.UID, fmt.Sprintf("%s automatic attempt %d failed: %v", n.Name, n.RestartAttempts, err))
			} else {
				runningVMs[n.UID] = true
			}
		}
	}
	// Segment nodes are not VMs and their NAT/WireGuard/Tailscale state
	// lives in the kernel/host, which a backend restart does not replay.
	// Re-apply every segment that is supposed to be on, and any segment a
	// still-running VM is wired into (its NAT must survive the restart).
	links, _ := s.Store.Links()
	linkedToRunning := map[string]bool{}
	for _, l := range links {
		if runningVMs[l.Source.NodeID] {
			linkedToRunning[l.Target.NodeID] = true
		}
		if runningVMs[l.Target.NodeID] {
			linkedToRunning[l.Source.NodeID] = true
		}
	}
	for i := range nodes {
		n := nodes[i]
		if !store.IsSegmentNode(&n) {
			continue
		}
		if n.DesiredPower == "on" || n.ObservedState == "running" || linkedToRunning[n.UID] {
			if _, err := s.activateSegment(ctx, &n); err != nil {
				s.Emit("segment_warn", n.UID, n.Name+": segment could not be re-applied after restart ("+err.Error()+")")
			}
		}
	}
}

// StartMonitors runs the telemetry sampler + crash watcher.
func (s *Server) StartMonitors(ctx context.Context) {
	go func() {
		t := time.NewTicker(2 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				s.sampleOnce(ctx)
			}
		}
	}()
}

func (s *Server) sampleOnce(ctx context.Context) {
	nodes, _ := s.Store.Nodes()
	for i := range nodes {
		n := nodes[i]
		if !store.IsVM(&n) {
			continue
		}
		if n.ObservedState == "running" {
			if !s.Runner.Alive(n.UID) {
				s.mu.Lock()
				intentional := s.guestOff[n.UID]
				if until, ok := s.stopping[n.UID]; ok && time.Now().Before(until) {
					intentional = true
				}
				s.mu.Unlock()
				if !intentional {
					n.ObservedState = "crashed"
					n.PID = 0
					_ = s.Store.SaveNode(&n)
					s.Emit("node_crashed", n.UID, n.Name+" stopped unexpectedly (QEMU died)")
					// auto-restart at most 2x (manual Start resets the counter)
					if n.DesiredPower == "on" && n.RestartAttempts < 1 {
						n.RestartAttempts++
						_ = s.Store.SaveNode(&n)
						go func(nn store.Node) {
							lock := s.nodeLock(nn.UID)
							if lock.TryLock() {
								defer lock.Unlock()
								_ = s.startNodeLocked(ctx, &nn, false)
							}
						}(n)
					}
				}
				continue
			}
			tel := s.Runner.SampleTelemetry(&n, func(iface string) (uint64, uint64) {
				return network.TapStats(ctx, iface)
			})
			// Per-NIC counters live inside QEMU. In socket fallback mode
			// there is no host tap interface to read, so the tap sum above
			// stays zero there; prefer the QMP counters whenever available.
			if rx, tx, ok := s.Runner.NetStats(n.UID); ok {
				tel.RxBytes = rx
				tel.TxBytes = tx
			}
			b, _ := json.Marshal(map[string]any{"type": "telemetry", "uid": n.UID, "telemetry": tel})
			s.Hub.Broadcast(b)
		}
	}
	// link states: recompute degraded/los/flapping
	links, _ := s.Store.Links()
	for _, l := range links {
		st := "down"
		srcN, err1 := s.Store.GetNode(l.Source.NodeID)
		dstN, err2 := s.Store.GetNode(l.Target.NodeID)
		if err1 == nil && err2 == nil {
			srcOn := nodeEffectivelyOn(srcN)
			dstOn := nodeEffectivelyOn(dstN)
			if srcOn && dstOn {
				margin := l.Media.RxDbmMargin()
				switch {
				case l.Media.Flapping || margin < 0:
					st = "flapping"
				case margin < 3 || l.Media.LossPct > 0:
					st = "degraded"
				default:
					st = "up"
				}
			}
			// passive power off forces down
			if (store.IsPassive(srcN) && srcN.Power == "off") || (store.IsPassive(dstN) && dstN.Power == "off") {
				st = "down"
			}
		}
		if st != l.State {
			l.State = st
			_ = s.Store.SaveLink(&l)
			s.Emit("link_state", l.Source.NodeID, fmt.Sprintf("link %s → %s", l.ID, st))
			b, _ := json.Marshal(map[string]any{"type": "link", "link": l})
			s.Hub.Broadcast(b)
		}
		if st == "flapping" || st == "los" {
			s.syncFlapper(l)
		} else {
			s.stopFlapper(l.ID)
			s.applyLinkCarrier(l, st == "up" || st == "degraded")
		}
	}

	// Uncabled ports must report no carrier in the guest.
	for i := range nodes {
		n := nodes[i]
		if !store.IsVM(&n) || n.ObservedState != "running" {
			continue
		}
		for _, p := range n.Ports {
			if !portLinked(nodes, links, n.UID, p.PortID) {
				s.applyCarrier(&n, p, false)
			}
		}
	}
}

func portLinked(nodes []store.Node, links []store.Link, uid, pid string) bool {
	for _, l := range links {
		if (l.Source.NodeID == uid && l.Source.PortID == pid) || (l.Target.NodeID == uid && l.Target.PortID == pid) {
			return true
		}
	}
	return false
}

// applyCarrier sets the guest-visible link state of one VM port via QMP
// set_link (both modes), plus the host tap state in tap mode.
func (s *Server) applyCarrier(n *store.Node, p store.Port, up bool) {
	s.applyCarrierForce(n, p, up, false)
}

func (s *Server) applyCarrierForce(n *store.Node, p store.Port, up bool, force bool) {
	if !store.IsVM(n) {
		return
	}
	key := n.UID + "/" + p.PortID
	s.carrierMu.Lock()
	if s.carrierState == nil {
		s.carrierState = map[string]bool{}
	}
	s.carrierState[key] = up
	s.carrierMu.Unlock()
	// Intentionally not deduped: a set_link issued while the guest driver
	// is still probing can be overwritten by the device reset that follows,
	// so the monitor re-asserts the correct carrier state every tick.
	_ = force
	// Guest-visible carrier is QMP set_link in BOTH modes: for tap netdevs
	// QEMU does not propagate the host tap admin state into the guest NIC,
	// so an uncabled e1000 port kept showing link-up ("R") in RouterOS
	// even with its host tap down. The host tap state additionally gates
	// actual traffic in tap mode.
	idx := -1
	for i, pp := range n.Ports {
		if pp.PortID == p.PortID {
			idx = i
			break
		}
	}
	if idx >= 0 {
		_ = s.Runner.SetNICLink(n.UID, fmt.Sprintf("net%d", idx), "nic"+p.PortID, up)
	}
	if s.Runner.NetMode == "socket" {
		return
	}
	if p.HostIf != "" {
		_ = network.SetLinkUp(context.Background(), p.HostIf, up)
	}
}

func (s *Server) applyLinkCarrier(l store.Link, up bool) {
	for _, e := range []store.End{l.Source, l.Target} {
		n, err := s.Store.GetNode(e.NodeID)
		if err != nil {
			continue
		}
		if p := findPort(n, e.PortID); p != nil {
			s.applyCarrier(n, *p, up)
		}
	}
}

func (s *Server) stopFlapper(linkID string) {
	s.mu.Lock()
	if c, ok := s.flapCancel[linkID]; ok {
		c()
		delete(s.flapCancel, linkID)
	}
	s.mu.Unlock()
}

func nodeEffectivelyOn(n *store.Node) bool {
	if store.IsPassive(n) {
		return n.Power != "off"
	}
	// "starting" counts as connected for carrier purposes: tearing the
	// tap down while a peer boots makes the managed switch's netifd skip
	// enslaving that port into its bridge for the whole session.
	switch n.ObservedState {
	case "running", "paused", "starting", "provisioning":
		return true
	}
	return false
}

func (s *Server) syncFlapper(l store.Link) {
	s.mu.Lock()
	if _, ok := s.flapCancel[l.ID]; ok {
		s.mu.Unlock()
		return // already flapping
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.flapCancel[l.ID] = cancel
	s.mu.Unlock()
	go func() {
		up := true
		t := time.NewTicker(700 * time.Millisecond)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				up = !up
				for _, e := range []store.End{l.Source, l.Target} {
					if n, err := s.Store.GetNode(e.NodeID); err == nil {
						if p := findPort(n, e.PortID); p != nil {
							s.applyCarrierForce(n, *p, up, true)
						}
					}
				}
				s.Emit("link_flap", l.Source.NodeID, fmt.Sprintf("link %s %s (flapping)", l.ID, map[bool]string{true: "up", false: "down"}[up]))
			}
		}
	}()
}

// --- WebSocket ---

func (s *Server) handleWSEvents(w http.ResponseWriter, r *http.Request, claims *auth.Claims) {
	c, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	defer c.CloseNow()
	ch := s.Hub.Subscribe(c, claims.JTI)
	defer func() {
		s.Hub.Unsubscribe(ch)
		s.broadcastPresence()
	}()
	s.broadcastPresence()
	// Keepalive: without pings, a vanished device (closed tab, lost network)
	// would linger in the presence count until a write happens to fail.
	go func() {
		tk := time.NewTicker(25 * time.Second)
		defer tk.Stop()
		for range tk.C {
			ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
			err := c.Ping(ctx)
			cancel()
			if err != nil {
				_ = c.CloseNow()
				return
			}
		}
	}()
	// Client -> server: ephemeral drag positions relayed to every other
	// client in realtime (not persisted; the resting position is saved by
	// the usual PATCH on drag stop).
	go func() {
		for {
			_, data, err := c.Read(r.Context())
			if err != nil {
				return
			}
			var msg struct {
				Type      string `json:"type"`
				Positions []struct {
					UID string  `json:"uid"`
					X   float64 `json:"x"`
					Y   float64 `json:"y"`
				} `json:"positions"`
			}
			if json.Unmarshal(data, &msg) != nil || msg.Type != "dragpos" || len(msg.Positions) == 0 || len(msg.Positions) > 64 {
				continue
			}
			clean := make([]map[string]any, 0, len(msg.Positions))
			for _, p := range msg.Positions {
				if p.UID == "" {
					continue
				}
				clean = append(clean, map[string]any{"uid": p.UID, "x": p.X, "y": p.Y})
			}
			if len(clean) == 0 {
				continue
			}
			b, _ := json.Marshal(map[string]any{"type": "dragpos", "positions": clean})
			s.Hub.Broadcast(b)
		}
	}()
	// initial snapshot (same payload as GET /api/workspace, incl. profiles)
	payload := s.workspacePayload()
	payload["online"] = s.Hub.Count()
	b, _ := json.Marshal(map[string]any{"type": "snapshot", "workspace": payload})
	_ = c.Write(r.Context(), websocket.MessageText, b)
	for {
		select {
		case <-r.Context().Done():
			return
		case b := <-ch:
			if err := c.Write(r.Context(), websocket.MessageText, b); err != nil {
				return
			}
		}
	}
}

func (s *Server) broadcastPresence() {
	b, _ := json.Marshal(map[string]any{"type": "presence", "online": s.Hub.Count()})
	s.Hub.Broadcast(b)
}

func (s *Server) handleWSTTY(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	if _, err := s.Store.GetNode(uid); err != nil {
		writeErr(w, 404, "node not found")
		return
	}
	c, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	defer c.CloseNow()
	// One shared session per node: the backend holds the single upstream
	// serial connection and fans output out to every attached client, so
	// several devices can watch and type into the same console.
	sess, ch, snapshot, err := s.joinTTY(uid)
	if err != nil {
		_ = c.Write(r.Context(), websocket.MessageText, []byte("\r\n[serial socket unavailable: "+err.Error()+"]\r\n"))
		return
	}
	defer s.leaveTTY(sess, ch)
	if len(snapshot) > 0 {
		if err := c.Write(r.Context(), websocket.MessageBinary, snapshot); err != nil {
			return
		}
	}
	go func() {
		for {
			_, data, err := c.Read(r.Context())
			if err != nil {
				return
			}
			sess.writeInput(data)
		}
	}()
	for data := range ch {
		if err := c.Write(r.Context(), websocket.MessageBinary, data); err != nil {
			return
		}
	}
}

var _ = strings.TrimSpace
