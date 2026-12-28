// Package archive streams .caeliaboard (tar.gz) export/import and the
// age-encrypted pair (.key.caeliaboard + .open.caeliaboard). Decryption is
// streamed age -> gzip -> tar into a staging dir; no plaintext temp files.
// Exports are stored on the host under the backups dir and managed via API.
package archive

import (
	"archive/tar"
	"compress/gzip"
	"crypto/rand"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"filippo.io/age"
	"filippo.io/age/agessh"

	"github.com/ernestoyoofi/caelia/internal/validator"
)

type Manager struct {
	ExportsDir string // host-side backup folder
	VolumesDir string // <uid>-disk0.qcow2 locations root
}

func (m *Manager) ensure() error { return os.MkdirAll(m.ExportsDir, 0o750) }

// ExportOptions controls an export job.
type ExportOptions struct {
	Name          string // base name without extension
	IncludeVolumes bool
	StripSecrets  bool
	Encrypt       bool
	WorkspaceJSON []byte
	Volumes       map[string]string // nodeUID -> qcow2 path
	WGTunnelFiles map[string][]byte // relative path -> content (bridge-tunnel/)
}

// Export writes the archive into ExportsDir and returns the stored filename.
// When Encrypt is set it returns "<name>.key.caeliaboard" plus the key
// filename "<name>.open.caeliaboard" (AGE-SECRET-KEY-1...).
func (m *Manager) Export(opts ExportOptions) (file string, keyFile string, err error) {
	if err := m.ensure(); err != nil {
		return "", "", err
	}
	name := opts.Name
	if name == "" {
		name = "caelia-backup"
	}
	plainPath := filepath.Join(m.ExportsDir, name+".caeliaboard")

	f, err := os.Create(plainPath)
	if err != nil {
		return "", "", err
	}
	gz := gzip.NewWriter(f)
	tw := tar.NewWriter(gz)
	writeFile := func(hname string, data []byte, mode int64) error {
		hdr := &tar.Header{Name: hname, Mode: mode, Size: int64(len(data))}
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		_, err := tw.Write(data)
		return err
	}
	if err := writeFile("caelia-workspace.json", opts.WorkspaceJSON, 0o644); err != nil {
		f.Close()
		return "", "", err
	}
	for rel, data := range opts.WGTunnelFiles {
		mode := int64(0o644)
		if strings.Contains(rel, "server/") || strings.Contains(rel, ".key") {
			mode = 0o600
		}
		if opts.StripSecrets && mode == 0o600 {
			continue
		}
		if err := writeFile("bridge-tunnel/"+rel, data, mode); err != nil {
			f.Close()
			return "", "", err
		}
	}
	if opts.IncludeVolumes {
		for uid, src := range opts.Volumes {
			data, err := os.ReadFile(src)
			if err != nil {
				f.Close()
				return "", "", fmt.Errorf("volume %s: %w", uid, err)
			}
			sum, err := validator.Sha256File(src)
			if err != nil {
				f.Close()
				return "", "", err
			}
			if err := writeFile(fmt.Sprintf("volumes/%s-disk0.qcow2.sha256", uid), []byte(sum+"  "+uid+"-disk0.qcow2\n"), 0o644); err != nil {
				f.Close()
				return "", "", err
			}
			hdr := &tar.Header{Name: fmt.Sprintf("volumes/%s-disk0.qcow2", uid), Mode: 0o600, Size: int64(len(data))}
			if err := tw.WriteHeader(hdr); err != nil {
				f.Close()
				return "", "", err
			}
			if _, err := tw.Write(data); err != nil {
				f.Close()
				return "", "", err
			}
		}
	}
	if err := tw.Close(); err != nil {
		f.Close()
		return "", "", err
	}
	if err := gz.Close(); err != nil {
		f.Close()
		return "", "", err
	}
	if err := f.Close(); err != nil {
		return "", "", err
	}
	if !opts.Encrypt {
		return filepath.Base(plainPath), "", nil
	}
	// age encryption: recipient is a fresh X25519 identity we generate.
	id, err := age.GenerateX25519Identity()
	if err != nil {
		return "", "", err
	}
	keyPath := filepath.Join(m.ExportsDir, name+".open.caeliaboard")
	if err := os.WriteFile(keyPath, []byte(id.String()+"\n"), 0o600); err != nil {
		return "", "", err
	}
	encPath := filepath.Join(m.ExportsDir, name+".key.caeliaboard")
	enc, err := os.Create(encPath)
	if err != nil {
		return "", "", err
	}
	w, err := age.Encrypt(enc, id.Recipient())
	if err != nil {
		enc.Close()
		return "", "", err
	}
	in, err := os.Open(plainPath)
	if err != nil {
		enc.Close()
		return "", "", err
	}
	if _, err := io.Copy(w, in); err != nil {
		in.Close()
		enc.Close()
		return "", "", err
	}
	in.Close()
	if err := w.Close(); err != nil {
		enc.Close()
		return "", "", err
	}
	if err := enc.Close(); err != nil {
		return "", "", err
	}
	_ = os.Remove(plainPath) // encrypted archive replaces the plaintext one
	return filepath.Base(encPath), filepath.Base(keyPath), nil
}

type ImportResult struct {
	WorkspaceJSON []byte
	Volumes       map[string]string // uid -> extracted qcow2 path
	StagingDir    string
}

// Import extracts an uploaded .caeliaboard (or .key with .open key content)
// into a staging dir, validating paths. Caller runs validator on JSON.
func (m *Manager) Import(r io.Reader, detectEncrypted func(r io.Reader) (io.Reader, bool, error), openKey string, staging string) (*ImportResult, error) {
	var src io.Reader = r
	if detectEncrypted != nil {
		var isEnc bool
		var err error
		src, isEnc, err = detectEncrypted(src)
		if err != nil {
			return nil, err
		}
		if isEnc {
			id, err := parseAgeIdentity(openKey)
			if err != nil {
				return nil, err
			}
			dec, err := age.Decrypt(src, id)
			if err != nil {
				return nil, fmt.Errorf("dekripsi age gagal: %w", err)
			}
			src = dec
		}
	}
	gz, err := gzip.NewReader(src)
	if err != nil {
		return nil, fmt.Errorf("bukan gzip yang valid: %w", err)
	}
	defer gz.Close()
	if err := os.MkdirAll(staging, 0o750); err != nil {
		return nil, err
	}
	res := &ImportResult{Volumes: map[string]string{}, StagingDir: staging}
	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		if hdr.Typeflag == tar.TypeSymlink || hdr.Typeflag == tar.TypeLink {
			return nil, fmt.Errorf("entri symlink/link ditolak: %s", hdr.Name)
		}
		target, err := validator.SafeTarEntry(hdr.Name, staging)
		if err != nil {
			return nil, err
		}
		switch hdr.Typeflag {
		case tar.TypeDir:
			_ = os.MkdirAll(target, 0o750)
		case tar.TypeReg:
			_ = os.MkdirAll(filepath.Dir(target), 0o750)
			data, err := io.ReadAll(tr)
			if err != nil {
				return nil, err
			}
			mode := os.FileMode(hdr.Mode & 0o777)
			if mode == 0 {
				mode = 0o644
			}
			if err := os.WriteFile(target, data, mode); err != nil {
				return nil, err
			}
			if hdr.Name == "caelia-workspace.json" {
				res.WorkspaceJSON = data
			}
			if strings.HasPrefix(hdr.Name, "volumes/") && strings.HasSuffix(hdr.Name, ".qcow2") {
				base := filepath.Base(hdr.Name)
				uid := strings.TrimSuffix(base, "-disk0.qcow2")
				res.Volumes[uid] = target
			}
		default:
			_, _ = io.Copy(io.Discard, tr)
		}
	}
	if res.WorkspaceJSON == nil {
		return nil, fmt.Errorf("caelia-workspace.json tidak ditemukan di arsip")
	}
	return res, nil
}

func parseAgeIdentity(s string) (age.Identity, error) {
	s = strings.TrimSpace(s)
	if strings.HasPrefix(s, "AGE-SECRET-KEY-") {
		return age.ParseX25519Identity(s)
	}
	if id, err := agessh.ParseIdentity([]byte(s)); err == nil {
		return id, nil
	}
	return nil, fmt.Errorf("format kunci .open.caeliaboard tidak dikenal (AGE-SECRET-KEY-1...)")
}

// DetectAge peeks the stream for the age header. It buffers the prefix so the
// original stream can be replayed.
func DetectAge(r io.Reader) (io.Reader, bool, error) {
	buf := make([]byte, 64)
	n, err := io.ReadFull(r, buf)
	if err != nil && err != io.ErrUnexpectedEOF && err != io.EOF {
		return r, false, err
	}
	prefix := string(buf[:n])
	isAge := strings.HasPrefix(prefix, "age-encryption.org/v1")
	combined := io.MultiReader(strings.NewReader(prefix), r)
	return combined, isAge, nil
}

func (m *Manager) List() ([]string, error) {
	if err := m.ensure(); err != nil {
		return nil, err
	}
	ents, err := os.ReadDir(m.ExportsDir)
	if err != nil {
		return nil, err
	}
	out := []string{}
	for _, e := range ents {
		if !e.IsDir() {
			out = append(out, e.Name())
		}
	}
	return out, nil
}

func (m *Manager) Path(name string) (string, error) {
	return validator.SafeTarEntry(name, m.ExportsDir)
}

func (m *Manager) Delete(name string) error {
	p, err := m.Path(name)
	if err != nil {
		return err
	}
	return os.Remove(p)
}

var _ = rand.Reader
