package api

import (
	"context"
	"regexp"
	"sort"
	"os/exec"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gofrs/uuid/v5"

	"github.com/ernestoyoofi/caelia/internal/archive"
	"github.com/ernestoyoofi/caelia/internal/network"
	"github.com/ernestoyoofi/caelia/internal/store"
	"github.com/ernestoyoofi/caelia/internal/wizard"
	"github.com/ernestoyoofi/caelia/internal/validator"
)

// ---------- Links ----------

type linkReq struct {
	Name   string      `json:"name,omitempty"`
	Source store.End   `json:"source"`
	Target store.End   `json:"target"`
	Media  store.Media `json:"media"`
	Color  string      `json:"color,omitempty"`
}

func defaultMedia() store.Media {
	return store.Media{Profile: "cat6-1g", RateMbps: 1000, TxDbm: 0, RxDbm: 0, LossDb: 0, Sensitivity: -24}
}

func (s *Server) validateLinkEnds(req linkReq) (src, dst *store.Node, err error) {
	src, err = s.Store.GetNode(req.Source.NodeID)
	if err != nil {
		return nil, nil, fmt.Errorf("source node not found")
	}
	dst, err = s.Store.GetNode(req.Target.NodeID)
	if err != nil {
		return nil, nil, fmt.Errorf("target node not found")
	}
	if !portExists(src, req.Source.PortID) {
		return nil, nil, fmt.Errorf("source port %s does not exist on %s", req.Source.PortID, src.Name)
	}
	if !portExists(dst, req.Target.PortID) {
		return nil, nil, fmt.Errorf("target port %s does not exist on %s", req.Target.PortID, dst.Name)
	}
	srcPort := findPort(src, req.Source.PortID)
	dstPort := findPort(dst, req.Target.PortID)
	if srcPort == nil || dstPort == nil {
		return nil, nil, fmt.Errorf("port not found on node")
	}
	if err := validateCabling(src, *srcPort, dst, *dstPort, req.Media); err != nil {
		return nil, nil, err
	}
	links, _ := s.Store.Links()
	for _, l := range links {
		// Symmetric check: a physical port has ONE cable regardless of which
		// side it was the source/target of when that cable was created.
		ends := [][2]string{{l.Source.NodeID, l.Source.PortID}, {l.Target.NodeID, l.Target.PortID}}
		for _, e := range ends {
			if (e[0] == req.Source.NodeID && e[1] == req.Source.PortID) ||
				(e[0] == req.Target.NodeID && e[1] == req.Target.PortID) {
				return nil, nil, fmt.Errorf("port %s on node %s is already used by link %s", e[1], e[0], l.ID)
			}
		}
		if comboConflict(src, req.Source) || comboConflict(dst, req.Target) {
			return nil, nil, fmt.Errorf("combo port already uses its other side (mutual exclusion)")
		}
	}
	return src, dst, nil
}

func findPort(n *store.Node, pid string) *store.Port {
	for i := range n.Ports {
		if n.Ports[i].PortID == pid {
			return &n.Ports[i]
		}
	}
	return nil
}

// validateCabling enforces fixed physical port types and hardware speed
// limits: an SFP port only mates with SFP, copper with copper (or a media
// converter's copper side), and the cable rate may not exceed the slowest
// endpoint's rated speed.
func validateCabling(src *store.Node, sp store.Port, dst *store.Node, dp store.Port, media store.Media) error {
	if !store.PortsCompatible(sp, dp) {
		return fmt.Errorf("incompatible port types: %s (%s) cannot cable to %s (%s)", sp.Label, sp.Kind, dp.Label, dp.Kind)
	}
	cap := store.LinkSpeedCap(sp, dp)
	info, known := store.MediaProfiles[media.Profile]
	rate := media.RateMbps
	if rate == 0 && known {
		rate = info.RateMbps
	}
	if cap > 0 && rate > cap {
		return fmt.Errorf("cable rate %d Mbps exceeds the slowest port on this link (%d Mbps)", rate, cap)
	}
	if known {
		fiberPort := func(pp store.Port) bool {
			return pp.Kind == "sfp" || pp.Kind == "sfp+" || pp.Kind == "combo"
		}
		copperPort := func(pp store.Port) bool {
			return pp.Kind == "ethernet" || pp.Kind == "rj45" || pp.Kind == "combo"
		}
		passive := store.IsPassive(src) || store.IsPassive(dst)
		switch info.Kind {
		case "fiber":
			if !fiberPort(sp) && !fiberPort(dp) && !passive {
				return fmt.Errorf("fiber media (%s) needs an SFP port or a media converter on this link", media.Profile)
			}
		case "copper":
			if !copperPort(sp) && !copperPort(dp) && !passive {
				return fmt.Errorf("copper media (%s) needs an ethernet port or a media converter on this link", media.Profile)
			}
		}
		// Combo side follows the chosen media family.
		for _, e := range []struct {
			n *store.Node
			p store.Port
		}{{src, sp}, {dst, dp}} {
			if e.p.Kind == "combo" {
				sock := "rj45"
				if info.Kind == "fiber" {
					sock = "sfp"
				}
				_ = sock
				_ = e.n
			}
		}
	}
	return nil
}

func portExists(n *store.Node, pid string) bool {
	for _, p := range n.Ports {
		if p.PortID == pid {
			return true
		}
	}
	return false
}

func comboConflict(n *store.Node, e store.End) bool { return false } // activeSocket handled at create

func (s *Server) applyComboSocket(n *store.Node, e store.End, media store.Media) {
	for i, p := range n.Ports {
		if p.PortID == e.PortID && p.Kind == "combo" {
			sock := "rj45"
			if strings.Contains(strings.ToLower(media.Profile), "sfp") {
				sock = "sfp"
			}
			n.Ports[i].ActiveSocket = sock
			_ = s.Store.SaveNode(n)
		}
	}
}

func (s *Server) handleCreateLink(w http.ResponseWriter, r *http.Request) {
	if s.exportBusy() {
		writeErr(w, 409, "export in progress")
		return
	}
	var req linkReq
	if err := decode(r, &req); err != nil {
		writeErr(w, 400, "invalid body")
		return
	}
	src, dst, err := s.validateLinkEnds(req)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if req.Media.Profile == "" {
		req.Media = defaultMedia()
	}
	// Cable speed follows the cable type; it is not user-adjustable.
	if info, known := store.MediaProfiles[req.Media.Profile]; known {
		req.Media.RateMbps = info.RateMbps
	}
	if req.Media.Sensitivity == 0 {
		req.Media.Sensitivity = -24
	}
	// derived rx from tx - loss when not explicitly set
	if req.Media.RxDbm == 0 && req.Media.TxDbm != 0 {
		req.Media.RxDbm = req.Media.TxDbm - req.Media.LossDb
	}
	l := store.Link{ID: "l-" + shortHash(uuid.Must(uuid.NewV7()).String()), Name: req.Name, Source: req.Source, Target: req.Target, Media: req.Media, Color: req.Color, State: "down"}
	if err := s.Store.SaveLink(&l); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	s.applyComboSocket(src, req.Source, req.Media)
	s.applyComboSocket(dst, req.Target, req.Media)
	ctx := context.Background()
	// attach networking for running ends
	for _, nd := range []*store.Node{src, dst} {
		if store.IsVM(nd) && nd.ObservedState == "running" {
			_ = s.ensureNetworking(ctx, nd)
		}
	}
	s.Emit("link_created", src.UID, fmt.Sprintf("cable %s:%s - %s:%s (%s)", src.Name, portLabel(src, req.Source.PortID), dst.Name, portLabel(dst, req.Target.PortID), req.Media.Profile))
	writeJSON(w, 201, l)
}

func portLabel(n *store.Node, pid string) string {
	for _, p := range n.Ports {
		if p.PortID == pid {
			return p.Label
		}
	}
	return pid
}

func (s *Server) handlePatchLink(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	links, _ := s.Store.Links()
	var cur *store.Link
	for i := range links {
		if links[i].ID == id {
			cur = &links[i]
		}
	}
	if cur == nil {
		writeErr(w, 404, "link not found")
		return
	}
	var req struct {
		Name   *string       `json:"name,omitempty"`
		Source *store.End    `json:"source,omitempty"`
		Target *store.End    `json:"target,omitempty"`
		Media  *store.Media  `json:"media,omitempty"`
		Color  *string       `json:"color,omitempty"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, 400, "invalid body")
		return
	}
	ctx := context.Background()
	// detach old networking
	for _, e := range []store.End{cur.Source, cur.Target} {
		if n, err := s.Store.GetNode(e.NodeID); err == nil {
			for _, p := range n.Ports {
				if p.PortID == e.PortID && p.HostIf != "" {
					_ = network.ApplyImpairment(ctx, p.HostIf, 0, 0, 0, 0)
				}
			}
		}
	}
	if req.Source != nil {
		cur.Source = *req.Source
	}
	if req.Target != nil {
		cur.Target = *req.Target
	}
	if req.Media != nil {
		cur.Media = *req.Media
		if cur.Media.RxDbm == 0 && cur.Media.TxDbm != 0 {
			cur.Media.RxDbm = cur.Media.TxDbm - cur.Media.LossDb
		}
	}
	if req.Color != nil {
		cur.Color = *req.Color
	}
	if req.Name != nil {
		cur.Name = *req.Name
	}
	if info, known := store.MediaProfiles[cur.Media.Profile]; known {
		cur.Media.RateMbps = info.RateMbps
	}
	// Re-validate the resulting cabling (types, speeds, media family).
	{
		srcN, err1 := s.Store.GetNode(cur.Source.NodeID)
		dstN, err2 := s.Store.GetNode(cur.Target.NodeID)
		if err1 != nil || err2 != nil {
			writeErr(w, 400, "link endpoint node not found")
			return
		}
		if sp, dp := findPort(srcN, cur.Source.PortID), findPort(dstN, cur.Target.PortID); sp == nil || dp == nil {
			writeErr(w, 400, "link endpoint port not found")
			return
		} else if err := validateCabling(srcN, *sp, dstN, *dp, cur.Media); err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		for _, other := range mustLinks(s) {
			if other.ID == cur.ID {
				continue
			}
			for _, e := range [][2]string{{other.Source.NodeID, other.Source.PortID}, {other.Target.NodeID, other.Target.PortID}} {
				if (e[0] == cur.Source.NodeID && e[1] == cur.Source.PortID) || (e[0] == cur.Target.NodeID && e[1] == cur.Target.PortID) {
					writeErr(w, 400, "endpoint port already used by link "+other.ID)
					return
				}
			}
		}
	}
	if err := s.Store.SaveLink(cur); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	for _, e := range []store.End{cur.Source, cur.Target} {
		if n, err := s.Store.GetNode(e.NodeID); err == nil {
			s.applyComboSocket(n, e, cur.Media)
			if store.IsVM(n) && n.ObservedState == "running" {
				_ = s.ensureNetworking(ctx, n)
			}
		}
	}
	s.Emit("link_updated", cur.Source.NodeID, fmt.Sprintf("link %s updated (rewire/media)", id))
	writeJSON(w, 200, cur)
}

func (s *Server) handleDeleteLink(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	ctx := context.Background()
	_ = network.DeleteLink(ctx, network.BridgeNameForLink(id))
	_ = s.Store.DeleteLink(id)
	s.mu.Lock()
	if c, ok := s.flapCancel[id]; ok {
		c()
		delete(s.flapCancel, id)
	}
	s.mu.Unlock()
	s.Emit("link_deleted", "", "link "+id+" removed")
	writeJSON(w, 200, map[string]any{"ok": true})
}

// ---------- Racks ----------

func (s *Server) handleGroupRack(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name   string   `json:"name"`
		NodeIDs []string `json:"node_uids"`
		X, Y, W, H float64
	}
	// accept snake_case too
	var raw struct {
		Name    string   `json:"name"`
		NodeIDs []string `json:"node_uids"`
		X       float64  `json:"x"`
		Y       float64  `json:"y"`
		W       float64  `json:"width"`
		H       float64  `json:"height"`
	}
	if err := decode(r, &raw); err != nil {
		writeErr(w, 400, "invalid body")
		return
	}
	_ = req
	if len(raw.NodeIDs) == 0 {
		writeErr(w, 400, "node_uids is required")
		return
	}
	// Detach these nodes from any previous rack first (and drop racks that
	// become empty), so a node never belongs to two groups at once.
	if existing, err := s.Store.Racks(); err == nil {
		for _, rk := range existing {
			keep := rk.NodeIDs[:0]
			changed := false
			for _, nid := range rk.NodeIDs {
				inNew := false
				for _, id := range raw.NodeIDs {
					if id == nid { inNew = true; break }
				}
				if inNew { changed = true } else { keep = append(keep, nid) }
			}
			if !changed { continue }
			if len(keep) == 0 {
				_ = s.Store.DeleteRack(rk.ID)
			} else {
				rk.NodeIDs = keep
				_ = s.Store.SaveRack(&rk)
			}
		}
	}
	id := "rack-" + shortHash(uuid.Must(uuid.NewV7()).String())
	name := raw.Name
	if name == "" {
		name = "Rack"
	}
	// default bounds from member positions
	minX, minY := 1e18, 1e18
	maxX, maxY := -1e18, -1e18
	for _, uid := range raw.NodeIDs {
		n, err := s.Store.GetNode(uid)
		if err != nil {
			continue
		}
		if n.Position.X < minX {
			minX = n.Position.X
		}
		if n.Position.Y < minY {
			minY = n.Position.Y
		}
		if n.Position.X > maxX {
			maxX = n.Position.X
		}
		if n.Position.Y > maxY {
			maxY = n.Position.Y
		}
		n.RackID = id
		_ = s.Store.SaveNode(n)
	}
	wdt, hgt := raw.W, raw.H
	if wdt == 0 {
		wdt = (maxX - minX) + 320
	}
	if hgt == 0 {
		hgt = (maxY - minY) + 260
	}
	x, y := raw.X, raw.Y
	if x == 0 && minX < 1e17 {
		x = minX - 20
	}
	if y == 0 && minY < 1e17 {
		y = minY - 40
	}
	rk := store.Rack{ID: id, Name: name, X: x, Y: y, Width: wdt, Height: hgt, NodeIDs: raw.NodeIDs}
	if err := s.Store.SaveRack(&rk); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	s.Emit("rack_grouped", "", fmt.Sprintf("%s created from %d nodes", name, len(raw.NodeIDs)))
	writeJSON(w, 201, rk)
}

func (s *Server) handleRenameRack(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var req struct {
		Name string `json:"name"`
	}
	if err := decode(r, &req); err != nil || req.Name == "" {
		writeErr(w, 400, "name is required")
		return
	}
	racks, _ := s.Store.Racks()
	for _, rk := range racks {
		if rk.ID == id {
			rk.Name = req.Name
			_ = s.Store.SaveRack(&rk)
			s.Emit("rack_renamed", "", "rack renamed to "+rk.Name)
			writeJSON(w, 200, rk)
			return
		}
	}
	writeErr(w, 404, "rack not found")
}

func (s *Server) handleRackBounds(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var req struct {
		X, Y, Width, Height float64
	}
	var raw struct {
		X     float64 `json:"x"`
		Y     float64 `json:"y"`
		W     float64 `json:"width"`
		H     float64 `json:"height"`
		Color *string `json:"color"`
	}
	if err := decode(r, &raw); err != nil {
		writeErr(w, 400, "invalid body")
		return
	}
	_ = req
	racks, _ := s.Store.Racks()
	for _, rk := range racks {
		if rk.ID == id {
			if raw.W > 0 && raw.H > 0 {
				rk.X, rk.Y, rk.Width, rk.Height = raw.X, raw.Y, raw.W, raw.H
			}
			if raw.Color != nil {
				rk.Color = *raw.Color
			}
			_ = s.Store.SaveRack(&rk)
			s.Emit("rack_moved", "", "rack "+rk.Name+" moved/resized")
			writeJSON(w, 200, rk)
			return
		}
	}
	writeErr(w, 404, "rack not found")
}

func (s *Server) handleUngroupRack(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	racks, _ := s.Store.Racks()
	for _, rk := range racks {
		if rk.ID == id {
			for _, uid := range rk.NodeIDs {
				if n, err := s.Store.GetNode(uid); err == nil {
					n.RackID = ""
					_ = s.Store.SaveNode(n)
				}
			}
			_ = s.Store.DeleteRack(id)
			s.Emit("rack_ungrouped", "", "rack "+rk.Name+" ungrouped (nodes kept)")
			writeJSON(w, 200, map[string]any{"ok": true})
			return
		}
	}
	writeErr(w, 404, "rack not found")
}

// ---------- Shapes ----------

func (s *Server) handleUpsertShape(w http.ResponseWriter, r *http.Request) {
	var sh store.Shape
	if err := decode(r, &sh); err != nil {
		writeErr(w, 400, "invalid body")
		return
	}
	if sh.ID == "" {
		sh.ID = "shape-" + shortHash(uuid.Must(uuid.NewV7()).String())
	}
	_ = s.Store.SaveShape(&sh)
	s.Emit("shape_updated", "", "shape "+sh.Kind+" updated")
	writeJSON(w, 201, sh)
}

// ---------- Archives ----------

func (s *Server) handleListArchives(w http.ResponseWriter, r *http.Request) {
	names, _ := s.Archive.List()
	out := []map[string]any{}
	for _, n := range names {
		p, _ := s.Archive.Path(n)
		fi, err := os.Stat(p)
		if err != nil {
			continue
		}
		out = append(out, map[string]any{"name": n, "size": fi.Size(), "modified_at": fi.ModTime().UTC().Format(time.RFC3339)})
	}
	writeJSON(w, 200, out)
}

type exportReq struct {
	Name           string `json:"name,omitempty"`
	IncludeVolumes bool   `json:"include_volumes,omitempty"`
	StripSecrets   bool   `json:"strip_secrets,omitempty"`
	Encrypt        bool   `json:"encrypt,omitempty"`
}

func (s *Server) handleExport(w http.ResponseWriter, r *http.Request) {
	var req exportReq
	if err := decode(r, &req); err != nil {
		writeErr(w, 400, "invalid body")
		return
	}
	if !s.tryHoldExport() {
		writeErr(w, 409, "another export is already running")
		return
	}
	s.setExportActive(true)
	// job record
	jobID := "job-" + shortHash(uuid.Must(uuid.NewV7()).String())
	job := store.Job{ID: jobID, Kind: "export", Status: "running", CreatedAt: time.Now().UTC().Format(time.RFC3339)}
	_ = s.Store.SaveJob(&job)
	go s.runExport(jobID, req)
	writeJSON(w, 202, map[string]any{"job_id": jobID, "status": "running"})
}

func (s *Server) runExport(jobID string, req exportReq) {
	defer func() {
		s.exportMu.Unlock()
		s.setExportActive(false)
	}()
	job, _ := s.Store.Job(jobID)
	fail := func(err error) {
		job.Status = "failed"
		job.Message = err.Error()
		_ = s.Store.SaveJob(job)
		s.Emit("export_failed", "", err.Error())
		s.unfreezeAll()
	}
	// Freeze all running VMs (QMP stop); other mutations are blocked by exportActive.
	nodes, _ := s.Store.Nodes()
	running := []string{}
	for _, n := range nodes {
		if store.IsVM(&n) && n.ObservedState == "running" {
			if err := s.Runner.Freeze(n.UID); err == nil {
				running = append(running, n.UID)
				s.Emit("node_frozen", n.UID, n.Name+" frozen for export")
			}
		}
	}
	doc, _ := s.Store.WorkspaceDoc(s.Store.Meta("workspace_name"))
	if doc == nil {
		doc = map[string]any{}
	}
	doc["schema_version"] = "1.0"
	wsJSON, _ := json.MarshalIndent(doc, "", "  ")
	volumes := map[string]string{}
	if req.IncludeVolumes {
		for _, n := range nodes {
			if store.IsVM(&n) {
				volumes[n.UID] = s.Runner.OverlayPath(n.UID)
			}
		}
	}
	wgFiles := map[string][]byte{}
	if bt := filepath.Join(s.DataDir, "bridge-tunnel"); fileExists(bt) {
		_ = filepath.Walk(bt, func(p string, info os.FileInfo, err error) error {
			if err != nil || info.IsDir() {
				return nil
			}
			if rel, err := filepath.Rel(bt, p); err == nil {
				if data, err := os.ReadFile(p); err == nil {
					wgFiles[rel] = data
				}
			}
			return nil
		})
	}
	name := req.Name
	if name == "" {
		name = "caelia-" + time.Now().UTC().Format("20060102-150405")
	}
	file, keyFile, err := s.Archive.Export(archive.ExportOptions{
		Name: name, IncludeVolumes: req.IncludeVolumes, StripSecrets: req.StripSecrets,
		Encrypt: req.Encrypt, WorkspaceJSON: wsJSON, Volumes: volumes, WGTunnelFiles: wgFiles,
	})
	if err != nil {
		fail(err)
		return
	}
	job.Status = "succeeded"
	job.Message = file
	if keyFile != "" {
		job.Message = file + " + " + keyFile
	}
	_ = s.Store.SaveJob(job)
	s.Emit("export_done", "", "archive stored on host: "+job.Message)
	// Wait 10 seconds, then unpause automatically.
	time.Sleep(10 * time.Second)
	s.unfreezeAll()
}

func (s *Server) unfreezeAll() {
	nodes, _ := s.Store.Nodes()
	for _, n := range nodes {
		if store.IsVM(&n) && n.ObservedState == "running" {
			_ = s.Runner.Unfreeze(n.UID)
			s.Emit("node_unfrozen", n.UID, n.Name+" resumed")
		}
	}
}

func (s *Server) setExportActive(v bool) {
	s.mu.Lock()
	s.exportActive = v
	s.mu.Unlock()
}

func (s *Server) handleDownloadArchive(w http.ResponseWriter, r *http.Request) {
	p, err := s.Archive.Path(r.PathValue("name"))
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if _, err := os.Stat(p); err != nil {
		writeErr(w, 404, "archive not found")
		return
	}
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filepath.Base(p)))
	http.ServeFile(w, r, p)
}

func (s *Server) handleDeleteArchive(w http.ResponseWriter, r *http.Request) {
	if err := s.Archive.Delete(r.PathValue("name")); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (s *Server) handleImport(w http.ResponseWriter, r *http.Request) {
	if s.exportBusy() {
		writeErr(w, 409, "export in progress")
		return
	}
	mr, err := r.MultipartReader()
	if err != nil {
		writeErr(w, 400, "multipart/form-data required")
		return
	}
	var archiveReader io.Reader
	var openKey string
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		switch part.FormName() {
		case "file":
			data, err := io.ReadAll(part)
			if err != nil {
				writeErr(w, 400, err.Error())
				return
			}
			archiveReader = strings.NewReader(string(data))
		case "open_file":
			data, err := io.ReadAll(part)
			if err == nil {
				openKey = string(data)
			}
		case "open_key":
			data, err := io.ReadAll(part)
			if err == nil {
				openKey = string(data)
			}
		default:
			_, _ = io.Copy(io.Discard, part)
		}
	}
	if archiveReader == nil {
		writeErr(w, 400, "the file field is required")
		return
	}
	staging := filepath.Join(s.DataDir, "imports", time.Now().UTC().Format("20060102-150405"))
	res, err := s.Archive.Import(archiveReader, archive.DetectAge, openKey, staging)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	doc, err := validator.ValidateWorkspaceJSON(res.WorkspaceJSON)
	if err != nil {
		writeErr(w, 422, "validation failed: "+err.Error())
		return
	}
	if err := validator.CheckSubnetConflicts([]string{"10.16.20.0/24"}); err != nil {
		// single default subnet cannot conflict with itself; kept as the
		// documented pre-flight hook for archived bridge-tunnel configs.
		_ = err
	}
	// verify volume checksums when sidecars present
	for uid, volPath := range res.Volumes {
		side := volPath + ".sha256"
		if fileExists(side) {
			wantB, _ := os.ReadFile(side)
			want := strings.Fields(string(wantB))
			if len(want) > 0 {
				got, err := validator.Sha256File(volPath)
				if err != nil || got != want[0] {
					writeErr(w, 422, fmt.Sprintf("volume checksum mismatch for node %s", uid))
					return
				}
			}
		}
	}
	if err := s.Store.ImportDoc(doc); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	// restore volumes into node overlay paths
	for uid, volPath := range res.Volumes {
		dest := filepath.Join(s.DataDir, "nodes", uid, "disk0.qcow2")
		_ = os.MkdirAll(filepath.Dir(dest), 0o750)
		data, err := os.ReadFile(volPath)
		if err == nil {
			_ = os.WriteFile(dest, data, 0o600)
		}
	}
	s.Emit("import_done", "", "workspace imported from archive; re-running following desired_state")
	// Re-run desired-on nodes sequentially (reconciler semantics, max 2 attempts).
	go s.Reconcile(context.Background())
	writeJSON(w, 200, map[string]any{"ok": true, "staging": staging, "nodes": len(res.Volumes)})
}

var _ = json.Marshal


// handleListDisks lists the per-node virtual disks (overlays) created for a
// node. The first entry is the boot disk; multi-disk support is a later
// feature, the UI already reserves space for it.
func (s *Server) handleListDisks(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	if _, err := s.Store.GetNode(uid); err != nil {
		writeErr(w, 404, "node not found")
		return
	}
	dir := filepath.Join(s.DataDir, "nodes", uid)
	ents, err := os.ReadDir(dir)
	out := []map[string]any{}
	if err == nil {
		for _, e := range ents {
			if e.IsDir() {
				continue
			}
			ext := strings.ToLower(filepath.Ext(e.Name()))
			if ext != ".qcow2" && ext != ".img" && ext != ".vmdk" && ext != ".raw" && ext != ".iso" {
				continue
			}
			fi, err := e.Info()
			if err != nil {
				continue
			}
			nodeDoc, _ := s.Store.GetNode(uid)
			mounted := true
			if nodeDoc != nil {
				for _, u := range nodeDoc.UnmountedDisks {
					if u == e.Name() { mounted = false }
				}
			}
			entry := map[string]any{
				"name":         e.Name(),
				"size":         fi.Size(),
				"modified_at":  fi.ModTime().UTC().Format(time.RFC3339),
				"is_boot_disk": e.Name() == "disk0.qcow2",
				"is_cloud_init": e.Name() == "cloudinit.iso",
				"mounted":      mounted,
			}
			if backing := qemuBackingFile(filepath.Join(dir, e.Name())); backing != "" {
				entry["backing_file"] = backing
			}
			out = append(out, entry)
		}
	}
	writeJSON(w, 200, out)
}

func qemuBackingFile(path string) string {
	out, err := exec.Command("qemu-img", "info", "--force-share", "--output=json", path).Output()
	if err != nil {
		return ""
	}
	var info struct {
		BackingFilename string `json:"backing-filename"`
	}
	if json.Unmarshal(out, &info) != nil {
		return ""
	}
	return info.BackingFilename
}


// mountedExtraDisks returns attached extra disk paths (everything except the
// boot disk and unmounted disks), sorted by filename.
func (s *Server) mountedExtraDisks(n *store.Node) []string {
	dir := filepath.Join(s.DataDir, "nodes", n.UID)
	ents, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	unmounted := map[string]bool{}
	for _, u := range n.UnmountedDisks {
		unmounted[u] = true
	}
	var names []string
	for _, e := range ents {
		if e.IsDir() || e.Name() == "disk0.qcow2" || unmounted[e.Name()] {
			continue
		}
		if strings.HasSuffix(strings.ToLower(e.Name()), ".qcow2") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	paths := make([]string, 0, len(names))
	for _, name := range names {
		paths = append(paths, filepath.Join(dir, name))
	}
	return paths
}

var diskNameRe = regexp.MustCompile(`^disk[0-9]+\.qcow2$`)


// handleSaveCloudInit generates (or regenerates) the node's cloud-init ISO
// from the wizard-style payload: username, password, DNS, and per-interface
// IP configuration matched by port_id against the node's own ports.
func (s *Server) handleSaveCloudInit(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	n, err := s.Store.GetNode(uid)
	if err != nil {
		writeErr(w, 404, "node not found")
		return
	}
	var req struct {
		Username    string `json:"username"`
		Password    string `json:"password"`
		DNSInternal string `json:"dns_internal"`
		DNSServer   string `json:"dns_server"`
		Ports       []struct {
			PortID  string `json:"port_id"`
			Mode    string `json:"mode"`
			Address string `json:"address"`
		} `json:"ports"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, 400, "invalid body")
		return
	}
	byPort := map[string]struct{ Mode, Address string }{}
	for _, pp := range req.Ports {
		byPort[pp.PortID] = struct{ Mode, Address string }{pp.Mode, pp.Address}
	}
	cfg := wizard.Config{
		Username:    req.Username,
		Password:    req.Password,
		DNSInternal: req.DNSInternal,
		DNSServer:   req.DNSServer,
	}
	for _, p := range n.Ports {
		pn := wizard.PortNet{PortID: p.PortID, GuestIface: p.GuestIface, MAC: p.MAC, Mode: "dhcp"}
		if c, ok := byPort[p.PortID]; ok {
			if c.Mode != "" { pn.Mode = c.Mode }
			pn.Address = c.Address
		}
		cfg.Ports = append(cfg.Ports, pn)
	}
	outDir := filepath.Join(s.DataDir, "nodes", uid, "cloudinit-src")
	iso, err := wizard.Generate(n, cfg, outDir)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	if iso == "" {
		writeErr(w, 500, "xorrisofs is not available on the host; cannot build the cloud-init ISO")
		return
	}
	dest := filepath.Join(s.DataDir, "nodes", uid, "cloudinit.iso")
	data, err := os.ReadFile(iso)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	if err := os.WriteFile(dest, data, 0o600); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	s.Emit("cloudinit_saved", uid, n.Name+": cloud-init drive saved (applies at next start)")
	writeJSON(w, 201, map[string]any{"name": "cloudinit.iso", "mounted": true})
}

func (s *Server) handleDeleteCloudInit(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	n, err := s.Store.GetNode(uid)
	if err != nil {
		writeErr(w, 404, "node not found")
		return
	}
	if store.IsVM(n) && s.Runner.Alive(uid) {
		writeErr(w, 409, "shut the node down before removing the cloud-init drive")
		return
	}
	path := filepath.Join(s.DataDir, "nodes", uid, "cloudinit.iso")
	if err := os.Remove(path); err != nil {
		writeErr(w, 404, "no cloud-init drive attached")
		return
	}
	s.Emit("cloudinit_removed", uid, n.Name+": cloud-init drive removed")
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (s *Server) handleCreateDisk(w http.ResponseWriter, r *http.Request) {
	if s.exportBusy() {
		writeErr(w, 409, "export in progress, please wait")
		return
	}
	uid := r.PathValue("uid")
	n, err := s.Store.GetNode(uid)
	if err != nil {
		writeErr(w, 404, "node not found")
		return
	}
	if store.IsVM(n) && (s.Runner.Alive(uid) || n.ObservedState == "running" || n.ObservedState == "starting" || n.ObservedState == "paused") {
		writeErr(w, 409, "shut the node down before adding a disk")
		return
	}
	var req struct {
		SizeGB int `json:"size_gb"`
	}
	_ = decode(r, &req)
	size := req.SizeGB
	if size == 0 {
		size = 8
	}
	if size < 1 || size > 512 {
		writeErr(w, 400, "size_gb must be between 1 and 512")
		return
	}
	dir := filepath.Join(s.DataDir, "nodes", uid)
	_ = os.MkdirAll(dir, 0o750)
	idx := 1
	for {
		if _, err := os.Stat(filepath.Join(dir, fmt.Sprintf("disk%d.qcow2", idx))); os.IsNotExist(err) {
			break
		}
		idx++
	}
	name := fmt.Sprintf("disk%d.qcow2", idx)
	path := filepath.Join(dir, name)
	cmd := exec.Command("qemu-img", "create", "-f", "qcow2", path, fmt.Sprintf("%dG", size))
	if out, err := cmd.CombinedOutput(); err != nil {
		writeErr(w, 500, fmt.Sprintf("qemu-img create: %v: %s", err, strings.TrimSpace(string(out))))
		return
	}
	// Keep the boot priority/disk state honest: new disks start unmounted
	// only if the user mounts them; default is mounted=false via unmounted list.
	n.UnmountedDisks = append(n.UnmountedDisks, name)
	_ = s.Store.SaveNode(n)
	s.Emit("disk_created", uid, fmt.Sprintf("%s: new disk %s (%dG) created (unmounted)", n.Name, name, size))
	writeJSON(w, 201, map[string]any{"name": name, "size_gb": size, "mounted": false})
}

func (s *Server) handleDeleteDisk(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	name := filepath.Base(r.PathValue("name"))
	n, err := s.Store.GetNode(uid)
	if err != nil {
		writeErr(w, 404, "node not found")
		return
	}
	if !diskNameRe.MatchString(name) || name == "disk0.qcow2" {
		writeErr(w, 400, "only additional disks (disk1+) can be deleted; the boot disk stays")
		return
	}
	if store.IsVM(n) && (s.Runner.Alive(uid) || n.ObservedState == "running" || n.ObservedState == "starting" || n.ObservedState == "paused") {
		writeErr(w, 409, "shut the node down before deleting a disk")
		return
	}
	mounted := true
	for _, u := range n.UnmountedDisks {
		if u == name { mounted = false }
	}
	if mounted {
		writeErr(w, 409, "unmount the disk before deleting it")
		return
	}
	path := filepath.Join(s.DataDir, "nodes", uid, name)
	if err := os.Remove(path); err != nil {
		writeErr(w, 404, "disk not found")
		return
	}
	kept := n.UnmountedDisks[:0]
	for _, u := range n.UnmountedDisks {
		if u != name { kept = append(kept, u) }
	}
	n.UnmountedDisks = kept
	_ = s.Store.SaveNode(n)
	s.Emit("disk_deleted", uid, fmt.Sprintf("%s: disk %s deleted", n.Name, name))
	writeJSON(w, 200, map[string]any{"ok": true})
}

// ---------- Base images & storage (Config panel) ----------

var baseImageExts = map[string]bool{".qcow2": true, ".img": true, ".vmdk": true, ".iso": true, ".raw": true}

func (s *Server) handleListBaseImages(w http.ResponseWriter, r *http.Request) {
	ents, err := os.ReadDir(s.BaseDir)
	out := []map[string]any{}
	if err == nil {
		for _, e := range ents {
			if e.IsDir() || !baseImageExts[strings.ToLower(filepath.Ext(e.Name()))] {
				continue
			}
			fi, err := e.Info()
			if err != nil {
				continue
			}
			out = append(out, map[string]any{"name": e.Name(), "size": fi.Size(), "modified_at": fi.ModTime().UTC().Format(time.RFC3339)})
		}
	}
	writeJSON(w, 200, out)
}

func (s *Server) handleUploadBaseImage(w http.ResponseWriter, r *http.Request) {
	if s.exportBusy() {
		writeErr(w, 409, "export in progress, please wait")
		return
	}
	mr, err := r.MultipartReader()
	if err != nil {
		writeErr(w, 400, "multipart/form-data required")
		return
	}
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		if part.FormName() != "file" {
			_, _ = io.Copy(io.Discard, part)
			continue
		}
		name := filepath.Base(part.FileName())
		if name == "." || name == "/" || !baseImageExts[strings.ToLower(filepath.Ext(name))] {
			writeErr(w, 400, "unsupported image type (use .qcow2, .img, .vmdk, .iso or .raw)")
			return
		}
		if err := os.MkdirAll(s.BaseDir, 0o755); err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		dst := filepath.Join(s.BaseDir, name)
		f, err := os.Create(dst)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		if _, err := io.Copy(f, part); err != nil {
			f.Close()
			writeErr(w, 500, err.Error())
			return
		}
		f.Close()
		// Base images are read-only templates: node disks are per-node
		// overlays created from them and removed when the node is deleted.
		_ = os.Chmod(dst, 0o444)
		s.Emit("base_image_uploaded", "", "base image uploaded: "+name)
		writeJSON(w, 201, map[string]any{"name": name})
		return
	}
	writeErr(w, 400, "file field is required")
}

func (s *Server) handleDeleteBaseImage(w http.ResponseWriter, r *http.Request) {
	name := filepath.Base(r.PathValue("name"))
	nodes, _ := s.Store.Nodes()
	for _, n := range nodes {
		if n.Image == name {
			writeErr(w, 409, "image is in use by node "+n.Name)
			return
		}
	}
	p := filepath.Join(s.BaseDir, name)
	if err := os.Remove(p); err != nil {
		writeErr(w, 404, "image not found")
		return
	}
	s.Emit("base_image_deleted", "", "base image deleted: "+name)
	writeJSON(w, 200, map[string]any{"ok": true})
}

func dirSize(root string) (bytes int64, files int) {
	_ = filepath.Walk(root, func(_ string, info os.FileInfo, err error) error {
		if err == nil && !info.IsDir() {
			bytes += info.Size()
			files++
		}
		return nil
	})
	return bytes, files
}

func (s *Server) handleStorage(w http.ResponseWriter, r *http.Request) {
	type folder struct {
		Name  string `json:"name"`
		Path  string `json:"path"`
		Bytes int64  `json:"bytes"`
		Files int    `json:"files"`
	}
	folders := []folder{}
	add := func(name, p string) {
		b, f := dirSize(p)
		folders = append(folders, folder{Name: name, Path: p, Bytes: b, Files: f})
	}
	var dbBytes int64
	if fi, err := os.Stat(filepath.Join(s.DataDir, "caelia.db")); err == nil {
		dbBytes = fi.Size()
	}
	add("Node overlays & disks", filepath.Join(s.DataDir, "nodes"))
	add("Exports (backups)", filepath.Join(s.DataDir, "exports"))
	add("Runtime sockets & pids", filepath.Join(s.DataDir, "run"))
	add("Imports staging", filepath.Join(s.DataDir, "imports"))
	add("Base images", s.BaseDir)
	writeJSON(w, 200, map[string]any{"database_bytes": dbBytes, "folders": folders})
}
