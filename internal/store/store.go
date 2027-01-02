// Package store is the SQLite persistence layer (modernc.org/sqlite, WAL).
// It owns the workspace graph: nodes (keyed by immutable UID), ports, links,
// racks, shapes, jobs, events and auth sessions.
package store

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

type Port struct {
	PortID       string `json:"port_id"`
	Label        string `json:"ui_label"`
	Kind         string `json:"kind"` // ethernet|sfp+|combo|r8152...
	GuestIface   string `json:"guest_iface"`
	PCIAddr      string `json:"pci_addr"`
	MAC          string `json:"mac"`
	HostIf       string `json:"host_if"`
	Slot         string `json:"slot"` // onboard|flexible_module|pcie_nic|custom
	SpeedMbps    int    `json:"speed_mbps,omitempty"`
	ActiveSocket string `json:"active_socket,omitempty"`
}

type Position struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	Z float64 `json:"z"`
}

type Node struct {
	UID            string   `json:"uid"`
	Name           string   `json:"name"`
	Type           string   `json:"type"` // router|switch|compute|custom|passive
	Subtype        string   `json:"subtype,omitempty"`
	Profile        string   `json:"profile"`
	ProfileVersion string   `json:"profile_version,omitempty"`
	Image          string   `json:"image,omitempty"`
	BootPriority   string   `json:"boot_priority,omitempty"` // disk|cd|network|menu
	MACPrefix      string   `json:"mac_prefix,omitempty"`
	SecureBoot     bool     `json:"secure_boot,omitempty"`
	Subnet         string   `json:"subnet,omitempty"` // cloud/expose/tailnet INTERFACE address (gateway IP/prefix), e.g. 10.0.0.1/30
	UnmountedDisks []string `json:"unmounted_disks,omitempty"` // disk filenames currently not attached
	Firmware       string   `json:"firmware"` // bios|uefi
	Machine        string   `json:"machine"`  // pc|q35
	NICModel       string   `json:"nic_model"`
	CPU            int      `json:"cpu"`
	RAMMB          int      `json:"ram_mb"`
	Locked         bool     `json:"locked"`
	CustomQemuOpts string   `json:"custom_qemu_opts,omitempty"`
	DesiredPower   string   `json:"desired_power"` // on|off
	ObservedState  string   `json:"observed_state"`
	RestartAttempts int     `json:"restart_attempts"`
	PID            int      `json:"pid,omitempty"`
	Position       Position `json:"position"`
	RackID         string   `json:"rack_id,omitempty"`
	Ports          []Port   `json:"ports"`
	// Passive-node / media fields (zero for VM nodes).
	MediaProfile string  `json:"media_profile,omitempty"`
	RxDbm        float64 `json:"rx_dbm,omitempty"`
	Power        string  `json:"power,omitempty"` // on|off (passive)
	CreatedAt    string  `json:"created_at"`
}

type Link struct {
	ID     string `json:"id"`
	Name   string `json:"name,omitempty"`
	Source End    `json:"source"`
	Target End    `json:"target"`
	Media  Media  `json:"media"`
	Color  string `json:"color,omitempty"`
	State  string `json:"state"` // up|down|degraded|los|flapping
}

type End struct {
	NodeID string `json:"node_id"`
	PortID string `json:"port_id"`
}

type Media struct {
	Profile     string  `json:"profile"`
	Vendor      string  `json:"vendor,omitempty"`
	RateMbps    int     `json:"rate_mbps"`
	TxDbm       float64 `json:"tx_dbm"`
	RxDbm       float64 `json:"rx_dbm"`
	LossDb      float64 `json:"loss_db"`
	Sensitivity float64 `json:"rx_sensitivity_dbm"`
	Flapping    bool    `json:"flapping"`
	DelayMs     int     `json:"delay_ms,omitempty"`
	LossPct     float64 `json:"loss_pct,omitempty"`
}

// RxDbmMargin returns the optical margin (dB) above receiver sensitivity.
// Zero-valued media (no optical data) reports a healthy margin.
func (m Media) RxDbmMargin() float64 {
	if m.TxDbm == 0 && m.RxDbm == 0 && m.LossDb == 0 {
		return 10
	}
	sens := m.Sensitivity
	if sens == 0 {
		sens = -24
	}
	rx := m.RxDbm
	if rx == 0 && m.TxDbm != 0 {
		rx = m.TxDbm - m.LossDb
	}
	return rx - sens
}

type Rack struct {
	ID     string   `json:"id"`
	Name   string   `json:"name"`
	X      float64  `json:"x"`
	Y      float64  `json:"y"`
	Width  float64  `json:"width"`
	Height float64  `json:"height"`
	Color  string   `json:"color,omitempty"`
	NodeIDs []string `json:"node_ids"`
}

type Shape struct {
	ID   string `json:"id"`
	Kind string `json:"kind"` // rect|ellipse|text|arrow
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	W    float64 `json:"width,omitempty"`
	H    float64 `json:"height,omitempty"`
	Text string  `json:"text,omitempty"`
	Color string `json:"color,omitempty"`
	BgColor string `json:"bg_color,omitempty"`
	BorderStyle string `json:"border_style,omitempty"` // solid|dashed|dotted (rect only)
}

type Job struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Status  string `json:"status"` // queued|running|succeeded|failed
	Message string `json:"message,omitempty"`
	CreatedAt string `json:"created_at"`
}

type Event struct {
	ID        int64  `json:"id"`
	Kind      string `json:"kind"`
	NodeUID   string `json:"node_uid,omitempty"`
	Message   string `json:"message"`
	CreatedAt string `json:"created_at"`
}

type Store struct{ db *sql.DB }

func Open(dataDir string) (*Store, error) {
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, err
	}
	path := filepath.Join(dataDir, "caelia.db")
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(ON)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1) // single workspace; avoids SQLITE_BUSY under WAL writes
	s := &Store{db: db}
	if err := s.migrate(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *Store) DB() *sql.DB { return s.db }

func (s *Store) migrate() error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)`,
		`CREATE TABLE IF NOT EXISTS nodes(uid TEXT PRIMARY KEY, seq INTEGER NOT NULL, doc TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS links(id TEXT PRIMARY KEY, doc TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS racks(id TEXT PRIMARY KEY, doc TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS shapes(id TEXT PRIMARY KEY, doc TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, doc TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, node_uid TEXT, message TEXT, created_at TEXT)`,
		`CREATE TABLE IF NOT EXISTS users(username TEXT PRIMARY KEY, pass_hash TEXT)`,
		`CREATE TABLE IF NOT EXISTS sessions(jti TEXT PRIMARY KEY, username TEXT, expires_at TEXT, created_at TEXT)`,
		`CREATE TABLE IF NOT EXISTS login_attempts(id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT, ip TEXT, created_at TEXT)`,
		`CREATE TABLE IF NOT EXISTS wg_clients(name TEXT PRIMARY KEY, pubkey TEXT, ip TEXT, created_at TEXT)`,
	}
	for _, q := range stmts {
		if _, err := s.db.Exec(q); err != nil {
			return err
		}
	}
	return nil
}

// --- generic doc helpers ---

func (s *Store) put(table, id string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`INSERT INTO `+table+`(id, doc) VALUES(?,?)
		ON CONFLICT(id) DO UPDATE SET doc=excluded.doc`, id, b)
	return err
}

func (s *Store) all(table string, out any) error {
	rows, err := s.db.Query(`SELECT doc FROM ` + table + ` ORDER BY rowid`)
	if err != nil {
		return err
	}
	defer rows.Close()
	items := []json.RawMessage{}
	for rows.Next() {
		var d []byte
		if err := rows.Scan(&d); err != nil {
			return err
		}
		items = append(items, d)
	}
	joined := []byte("[")
	for i, it := range items {
		if i > 0 {
			joined = append(joined, ',')
		}
		joined = append(joined, it...)
	}
	joined = append(joined, ']')
	return json.Unmarshal(joined, out)
}

// --- nodes ---

func normalizePorts(n *Node) {
	if n.Ports == nil {
		n.Ports = []Port{}
	}
	if n.UnmountedDisks == nil {
		n.UnmountedDisks = []string{}
	}
}

func (s *Store) CreateNode(n *Node) error {
	normalizePorts(n)
	var seq int
	err := s.db.QueryRow(`SELECT COALESCE(MAX(seq),0)+1 FROM nodes`).Scan(&seq)
	if err != nil {
		return err
	}
	b, err := json.Marshal(n)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`INSERT INTO nodes(uid, seq, doc) VALUES(?,?,?)`, n.UID, seq, b)
	return err
}

func (s *Store) NodeCount() int {
	var c int
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM nodes`).Scan(&c)
	return c
}

func (s *Store) NodeSeq(uid string) int {
	var seq int
	_ = s.db.QueryRow(`SELECT seq FROM nodes WHERE uid=?`, uid).Scan(&seq)
	return seq
}

func (s *Store) GetNode(uid string) (*Node, error) {
	var doc []byte
	err := s.db.QueryRow(`SELECT doc FROM nodes WHERE uid=?`, uid).Scan(&doc)
	if err != nil {
		return nil, err
	}
	var n Node
	return &n, json.Unmarshal(doc, &n)
}

func (s *Store) SaveNode(n *Node) error {
	normalizePorts(n)
	b, err := json.Marshal(n)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`UPDATE nodes SET doc=? WHERE uid=?`, b, n.UID)
	return err
}

func (s *Store) DeleteNode(uid string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM nodes WHERE uid=?`, uid); err != nil {
		return err
	}
	// cascade: drop links touching this node, remove from racks
	var lids []string
	var docs [][]byte
	r2, _ := tx.Query(`SELECT id, doc FROM links`)
	for r2.Next() {
		var id string
		var d []byte
		_ = r2.Scan(&id, &d)
		lids = append(lids, id)
		docs = append(docs, d)
	}
	r2.Close()
	for i, d := range docs {
		var l Link
		_ = json.Unmarshal(d, &l)
		if l.Source.NodeID == uid || l.Target.NodeID == uid {
			_, _ = tx.Exec(`DELETE FROM links WHERE id=?`, lids[i])
		}
	}
	var racks []Rack
	{
		r3, err := tx.Query(`SELECT doc FROM racks`)
		if err == nil {
			for r3.Next() {
				var d []byte
				_ = r3.Scan(&d)
				var rk Rack
				_ = json.Unmarshal(d, &rk)
				racks = append(racks, rk)
			}
			r3.Close()
		}
	}
	for _, rk := range racks {
		changed := false
		out := rk.NodeIDs[:0]
		for _, id := range rk.NodeIDs {
			if id == uid {
				changed = true
				continue
			}
			out = append(out, id)
		}
		if changed {
			if len(out) == 0 {
				// Last member left the rack: remove the empty rack entirely
				// instead of leaving an empty box on the canvas.
				_, _ = tx.Exec(`DELETE FROM racks WHERE id=?`, rk.ID)
				continue
			}
			rk.NodeIDs = out
			b, _ := json.Marshal(rk)
			_, _ = tx.Exec(`UPDATE racks SET doc=? WHERE id=?`, b, rk.ID)
		}
	}
	return tx.Commit()
}

func (s *Store) Nodes() ([]Node, error) {
	var ns []Node
	err := s.all("nodes", &ns)
	if ns == nil {
		ns = []Node{}
	}
	return ns, err
}

func (s *Store) MACInUse(mac string) bool {
	var ns []Node
	_ = s.all("nodes", &ns)
	for _, n := range ns {
		for _, p := range n.Ports {
			if p.MAC == mac {
				return true
			}
		}
	}
	return false
}

// --- links / racks / shapes / jobs ---

func (s *Store) SaveLink(l *Link) error { return s.put("links", l.ID, l) }
func (s *Store) DeleteLink(id string) error {
	_, err := s.db.Exec(`DELETE FROM links WHERE id=?`, id)
	return err
}
func (s *Store) Links() ([]Link, error) {
	var ls []Link
	err := s.all("links", &ls)
	if ls == nil {
		ls = []Link{}
	}
	return ls, err
}
func (s *Store) SaveRack(r *Rack) error { return s.put("racks", r.ID, r) }
func (s *Store) DeleteRack(id string) error {
	_, err := s.db.Exec(`DELETE FROM racks WHERE id=?`, id)
	return err
}
func (s *Store) Racks() ([]Rack, error) {
	var rs []Rack
	err := s.all("racks", &rs)
	if rs == nil {
		rs = []Rack{}
	}
	return rs, err
}
func (s *Store) SaveShape(sh *Shape) error { return s.put("shapes", sh.ID, sh) }
func (s *Store) DeleteShape(id string) error {
	_, err := s.db.Exec(`DELETE FROM shapes WHERE id=?`, id)
	return err
}
func (s *Store) Shapes() ([]Shape, error) {
	var ss []Shape
	err := s.all("shapes", &ss)
	if ss == nil {
		ss = []Shape{}
	}
	return ss, err
}
func (s *Store) SaveJob(j *Job) error { return s.put("jobs", j.ID, j) }
func (s *Store) Job(id string) (*Job, error) {
	var doc []byte
	err := s.db.QueryRow(`SELECT doc FROM jobs WHERE id=?`, id).Scan(&doc)
	if err != nil {
		return nil, err
	}
	var j Job
	return &j, json.Unmarshal(doc, &j)
}

// --- events ---

func (s *Store) LogEvent(kind, nodeUID, msg string) Event {
	ev := Event{Kind: kind, NodeUID: nodeUID, Message: msg, CreatedAt: time.Now().UTC().Format(time.RFC3339)}
	res, _ := s.db.Exec(`INSERT INTO events(kind,node_uid,message,created_at) VALUES(?,?,?,?)`, kind, nodeUID, msg, ev.CreatedAt)
	if res != nil {
		ev.ID, _ = res.LastInsertId()
	}
	return ev
}

func (s *Store) Events(limit int) ([]Event, error) {
	rows, err := s.db.Query(`SELECT id,kind,COALESCE(node_uid,''),message,created_at FROM events ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Event{}
	for rows.Next() {
		var e Event
		if err := rows.Scan(&e.ID, &e.Kind, &e.NodeUID, &e.Message, &e.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, nil
}

// --- meta / users / sessions ---

func (s *Store) Meta(key string) string {
	var v string
	_ = s.db.QueryRow(`SELECT value FROM meta WHERE key=?`, key).Scan(&v)
	return v
}

func (s *Store) SetMeta(key, value string) error {
	_, err := s.db.Exec(`INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, value)
	return err
}

func (s *Store) UserHash(username string) string {
	var h string
	_ = s.db.QueryRow(`SELECT pass_hash FROM users WHERE username=?`, username).Scan(&h)
	return h
}

func (s *Store) HasAnyUser() bool {
	var c int
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&c)
	return c > 0
}

func (s *Store) SetUser(username, hash string) error {
	_, err := s.db.Exec(`INSERT INTO users(username,pass_hash) VALUES(?,?) ON CONFLICT(username) DO UPDATE SET pass_hash=excluded.pass_hash`, username, hash)
	return err
}

func (s *Store) AddSession(jti, username string, exp time.Time) error {
	_, err := s.db.Exec(`INSERT INTO sessions(jti,username,expires_at,created_at) VALUES(?,?,?,?)`,
		jti, username, exp.Format(time.RFC3339), time.Now().UTC().Format(time.RFC3339))
	return err
}

func (s *Store) SessionValid(jti string) bool {
	var exp string
	err := s.db.QueryRow(`SELECT expires_at FROM sessions WHERE jti=?`, jti).Scan(&exp)
	if err != nil {
		return false
	}
	t, _ := time.Parse(time.RFC3339, exp)
	return time.Now().UTC().Before(t)
}

func (s *Store) RevokeSession(jti string) error {
	_, err := s.db.Exec(`DELETE FROM sessions WHERE jti=?`, jti)
	return err
}

func (s *Store) RecordLoginAttempt(username, ip string) {
	_, _ = s.db.Exec(`INSERT INTO login_attempts(username,ip,created_at) VALUES(?,?,?)`,
		username, ip, time.Now().UTC().Format(time.RFC3339))
}

// LoginAttemptsSince returns failed attempts in [since, now) for this identity.
func (s *Store) LoginAttemptsSince(username, ip string, since time.Time) int {
	var c int
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM login_attempts WHERE username=? AND ip=? AND created_at>=?`,
		username, ip, since.Format(time.RFC3339)).Scan(&c)
	return c
}

func (s *Store) WorkspaceDoc(name string) (map[string]any, error) {
	nodes, _ := s.Nodes()
	links, _ := s.Links()
	racks, _ := s.Racks()
	shapes, _ := s.Shapes()
	return map[string]any{
		"schema_version": "1.0",
		"workspace_name": name,
		"exported_at":    time.Now().UTC().Format(time.RFC3339),
		"nodes":          nodes,
		"links":          links,
		"racks":          racks,
		"shapes":         shapes,
	}, nil
}

// ImportDoc replaces links/racks/shapes and upserts nodes inside one tx.
func (s *Store) ImportDoc(doc map[string]any) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM nodes`); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM links`); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM racks`); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM shapes`); err != nil {
		return err
	}
	insert := func(table, id string, v any) error {
		b, err := json.Marshal(v)
		if err != nil {
			return err
		}
		if table == "nodes" {
			_, err = tx.Exec(`INSERT INTO nodes(uid,seq,doc) VALUES(?,?,?)`, id, 0, b)
			return err
		}
		_, err = tx.Exec(`INSERT INTO `+table+`(id,doc) VALUES(?,?)`, id, b)
		return err
	}
	var nodes []Node
	if b, err := json.Marshal(doc["nodes"]); err == nil {
		_ = json.Unmarshal(b, &nodes)
	}
	seq := 0
	for i := range nodes {
		seq++
		n := nodes[i]
		normalizePorts(&n)
		nodes[i] = n
		b, _ := json.Marshal(n)
		id := n.UID
		if _, err := tx.Exec(`INSERT INTO nodes(uid,seq,doc) VALUES(?,?,?)`, id, seq, b); err != nil {
			return fmt.Errorf("node %s: %w", id, err)
		}
	}
	var links []Link
	if b, err := json.Marshal(doc["links"]); err == nil {
		_ = json.Unmarshal(b, &links)
	}
	for _, l := range links {
		if err := insert("links", l.ID, l); err != nil {
			return err
		}
	}
	var racks []Rack
	if b, err := json.Marshal(doc["racks"]); err == nil {
		_ = json.Unmarshal(b, &racks)
	}
	for _, r := range racks {
		if err := insert("racks", r.ID, r); err != nil {
			return err
		}
	}
	var shapes []Shape
	if b, err := json.Marshal(doc["shapes"]); err == nil {
		_ = json.Unmarshal(b, &shapes)
	}
	for _, sh := range shapes {
		if err := insert("shapes", sh.ID, sh); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// --- WireGuard expose clients ---

type WGClient struct {
	Name      string `json:"name"`
	PublicKey string `json:"public_key"`
	IP        string `json:"ip"`
	CreatedAt string `json:"created_at"`
}

func (s *Store) WGClients() []WGClient {
	rows, err := s.db.Query(`SELECT name, pubkey, ip, created_at FROM wg_clients ORDER BY created_at, name`)
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := []WGClient{}
	for rows.Next() {
		var c WGClient
		if err := rows.Scan(&c.Name, &c.PublicKey, &c.IP, &c.CreatedAt); err == nil {
			out = append(out, c)
		}
	}
	return out
}

func (s *Store) AddWGClient(c WGClient) error {
	_, err := s.db.Exec(`INSERT INTO wg_clients(name, pubkey, ip, created_at) VALUES(?,?,?,?)`, c.Name, c.PublicKey, c.IP, c.CreatedAt)
	return err
}

func (s *Store) DeleteWGClient(name string) error {
	_, err := s.db.Exec(`DELETE FROM wg_clients WHERE name=?`, name)
	return err
}
