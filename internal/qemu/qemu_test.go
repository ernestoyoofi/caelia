package qemu

import (
	"strings"
	"testing"

	"github.com/ernestoyoofi/caelia/internal/store"
)

func TestSplitArgs(t *testing.T) {
	got, err := SplitArgs(`-cpu host -name "my vm" -append 'root=/dev/vda console=ttyS0'`)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"-cpu", "host", "-name", "my vm", "-append", "root=/dev/vda console=ttyS0"}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("got %q want %q", got, want)
	}
}

func TestValidateCustomOpts(t *testing.T) {
	if err := ValidateCustomOpts("-cpu host", false); err != nil {
		t.Fatal(err)
	}
	if err := ValidateCustomOpts("-netdev tap,id=n0,ifname=tap0", false); err == nil {
		t.Fatal("netdev override accepted on non-custom node")
	}
	if err := ValidateCustomOpts("-device virtio-net-pci,netdev=n0", false); err == nil {
		t.Fatal("NIC device override accepted on non-custom node")
	}
	if err := ValidateCustomOpts("-netdev tap,id=n0,ifname=tap0", true); err != nil {
		t.Fatalf("custom node netdev rejected: %v", err)
	}
}

func TestBuildArgs(t *testing.T) {
	r := &Runner{DataDir: "/tmp/data", BaseDir: "/tmp/base", RuntimeDir: "/tmp/run"}
	n := &store.Node{
		UID: "u1", Machine: "pc", CPU: 1, RAMMB: 512, NICModel: "virtio-net-pci",
		Ports: []store.Port{{PortID: "p0", MAC: "52:54:00:00:00:01", HostIf: "tap-u1-p0", PCIAddr: "0x10"}},
	}
	args, err := r.BuildArgs(n, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(args, " ")
	for _, want := range []string{"tap,id=net0,ifname=tap-u1-p0", "mac=52:54:00:00:00:01", "addr=0x10", "-qmp", "qmp.sock", "-serial"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("args missing %q in %s", want, joined)
		}
	}
}
