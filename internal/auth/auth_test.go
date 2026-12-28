package auth

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/ernestoyoofi/caelia/internal/store"
)

func TestHashVerifyPassword(t *testing.T) {
	h, err := HashPassword("s3cret-pw")
	if err != nil {
		t.Fatal(err)
	}
	if !VerifyPassword("s3cret-pw", h) {
		t.Fatal("correct password rejected")
	}
	if VerifyPassword("wrong", h) {
		t.Fatal("wrong password accepted")
	}
	if VerifyPassword("s3cret-pw", "not-a-hash") {
		t.Fatal("garbage hash accepted")
	}
}

func TestLoginRateLimitAndRevocation(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "data"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.DB().Close()
	svc := New(st, []byte("test-secret-at-least-16-bytes"))
	if err := st.SetUser("admin", mustHash(t, "pw123456")); err != nil {
		t.Fatal(err)
	}
	// 5 bad attempts within a minute, then even the right password is limited.
	for i := 0; i < 5; i++ {
		_, _, err := svc.Login("admin", "wrong", "1.2.3.4")
		if err != ErrBadCredentials {
			t.Fatalf("attempt %d: got %v, want bad credentials", i, err)
		}
	}
	if _, _, err := svc.Login("admin", "pw123456", "1.2.3.4"); err != ErrRateLimited {
		t.Fatalf("6th attempt: got %v, want rate limited", err)
	}
	// different IP is not limited
	tok, _, err := svc.Login("admin", "pw123456", "5.6.7.8")
	if err != nil {
		t.Fatalf("other IP login: %v", err)
	}
	claims, err := svc.Parse(tok)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if err := svc.Logout(claims.JTI); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Parse(tok); err == nil {
		t.Fatal("token still valid after logout revocation")
	}
	_ = time.Now()
}

func mustHash(t *testing.T, pw string) string {
	t.Helper()
	h, err := HashPassword(pw)
	if err != nil {
		t.Fatal(err)
	}
	return h
}
