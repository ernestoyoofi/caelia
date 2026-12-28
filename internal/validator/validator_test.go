package validator

import (
	"path/filepath"
	"testing"
)

func TestSafeTarEntry(t *testing.T) {
	dest := t.TempDir()
	if _, err := SafeTarEntry("volumes/a-disk0.qcow2", dest); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"../escape", "/etc/passwd", "a/../../escape", ".."} {
		if _, err := SafeTarEntry(bad, dest); err == nil {
			t.Fatalf("expected rejection for %q", bad)
		}
	}
	if filepath.Separator == '/' {
		// sanity: clean join stays inside dest
		got, _ := SafeTarEntry("caelia-workspace.json", dest)
		if got != filepath.Join(dest, "caelia-workspace.json") {
			t.Fatalf("unexpected %s", got)
		}
	}
}

func TestValidateWorkspaceJSON(t *testing.T) {
	good := []byte(`{"schema_version":"1.0","nodes":[{"uid":"n1","type":"custom","profile":"custom-node","ports":[{"port_id":"p0","mac":"52:54:00:00:00:01"}]}],"links":[]}`)
	if _, err := ValidateWorkspaceJSON(good); err != nil {
		t.Fatalf("good doc rejected: %v", err)
	}
	dup := []byte(`{"schema_version":"1.0","nodes":[{"uid":"n1","type":"custom","profile":"custom-node","ports":[{"port_id":"p0","mac":"52:54:00:00:00:01"}]},{"uid":"n2","type":"custom","profile":"custom-node","ports":[{"port_id":"p0","mac":"52:54:00:00:00:01"}]}],"links":[]}`)
	if _, err := ValidateWorkspaceJSON(dup); err == nil {
		t.Fatal("duplicate MAC accepted")
	}
	badVer := []byte(`{"schema_version":"2.0","nodes":[]}`)
	if _, err := ValidateWorkspaceJSON(badVer); err == nil {
		t.Fatal("schema 2.0 accepted")
	}
	badMAC := []byte(`{"schema_version":"1.0","nodes":[{"uid":"n1","type":"custom","profile":"custom-node","ports":[{"port_id":"p0","mac":"zz"}]}],"links":[]}`)
	if _, err := ValidateWorkspaceJSON(badMAC); err == nil {
		t.Fatal("bad MAC accepted")
	}
}

func TestSubnetConflicts(t *testing.T) {
	if err := CheckSubnetConflicts([]string{"10.16.20.0/24", "192.168.1.0/24"}); err != nil {
		t.Fatal(err)
	}
	if err := CheckSubnetConflicts([]string{"10.16.20.0/24", "10.16.20.128/25"}); err == nil {
		t.Fatal("overlapping subnets accepted")
	}
}
