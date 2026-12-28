// Caelia — single-workspace real-time network & hardware topology simulator.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/ernestoyoofi/caelia/internal/api"
	"github.com/ernestoyoofi/caelia/internal/archive"
	"github.com/ernestoyoofi/caelia/internal/auth"
	"github.com/ernestoyoofi/caelia/internal/hub"
	"github.com/ernestoyoofi/caelia/internal/qemu"
	"github.com/ernestoyoofi/caelia/internal/store"
	"github.com/ernestoyoofi/caelia/internal/webdist"
)

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func main() {
	logger := slog.New(slog.NewTextHandler(os.Stdout, nil))
	dataDir := env("CAELIA_DATA_DIR", "data")
	addr := env("CAELIA_ADDR", ":8080")
	webDir := env("CAELIA_WEB_DIR", "web/dist")
	baseDir := env("CAELIA_BASE_DIR", filepath.Join(dataDir, "base-images"))
	if _, err := os.Stat(baseDir); os.IsNotExist(err) {
		baseDir = env("CAELIA_BASE_DIR", "base-images")
	}
	// Always absolute so qcow2 backing paths survive launches from any cwd.
	if abs, err := filepath.Abs(baseDir); err == nil {
		baseDir = abs
	}
	if abs, err := filepath.Abs(dataDir); err == nil {
		dataDir = abs
	}
	qemuBin := env("CAELIA_QEMU", "qemu-system-x86_64")

	st, err := store.Open(dataDir)
	if err != nil {
		logger.Error("open store", "error", err)
		os.Exit(1)
	}
	defer st.DB().Close()

	// JWT secret: env override, else persisted random secret.
	secretHex := env("CAELIA_JWT_SECRET", "")
	if secretHex == "" {
		secretHex = st.Meta("jwt_secret")
		if secretHex == "" {
			b := make([]byte, 32)
			_, _ = rand.Read(b)
			secretHex = hex.EncodeToString(b)
			_ = st.SetMeta("jwt_secret", secretHex)
		}
	}
	secret, _ := hex.DecodeString(secretHex)
	if len(secret) < 16 {
		secret = []byte(secretHex)
	}
	// First-run setup happens in the browser: the backend only holds a
	// setup key (env CAELIA_SETUP_KEY, or a generated one printed once in
	// the log). The setup form on the frontend must present this key to
	// create the single user. No username/password is seeded from env.
	authSvc, generatedKey := auth.New(st, secret, os.Getenv("CAELIA_SETUP_KEY"))
	if authSvc.SetupNeeded() {
		if generatedKey != "" {
			logger.Warn("first-run setup pending: open the UI and enter this setup key", "setup_key", generatedKey)
		} else {
			logger.Info("first-run setup pending: open the UI and enter the CAELIA_SETUP_KEY you configured")
		}
	}
	if st.Meta("workspace_name") == "" {
		_ = st.SetMeta("workspace_name", "default")
	}

	runner := &qemu.Runner{
		DataDir:    dataDir,
		BaseDir:    baseDir,
		RuntimeDir: filepath.Join(dataDir, "run"),
		QemuBinary: qemuBin,
		NetMode:    qemu.ProbeNetMode(),
	}
	if runner.NetMode == "socket" {
		logger.Warn("native tap networking unavailable (/dev/net/tun missing or tap creation failed): falling back to QEMU socket/multicast networking. Performance may be lower and tc impairment, passive media emulation, WireGuard bridge, and NAT uplink are unavailable.")
	} else {
		logger.Info("native tap networking available (/dev/net/tun)")
	}
	h := hub.New()
	arch := &archive.Manager{
		ExportsDir: filepath.Join(dataDir, "exports"),
		VolumesDir: filepath.Join(dataDir, "nodes"),
	}
	srv := api.NewServer(st, authSvc, h, runner, arch, dataDir, webDir)
	// Single binary serves the embedded Vite build at the same origin as the
	// API (no nginx needed). WebDir on disk is only a dev fallback.
	if sub, err := fs.Sub(webdist.FS, "dist"); err == nil {
		if _, err := fs.Stat(sub, "index.html"); err == nil {
			srv.StaticFS = sub
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// Reconcile desired vs actual state (adopt running QEMUs, retry <=2).
	go srv.Reconcile(ctx)
	srv.StartMonitors(ctx)

	httpSrv := &http.Server{
		Addr:              addr,
		Handler:           srv.Routes(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		logger.Info("caelia listening", "addr", addr, "data", dataDir, "web", webDir, "base_images", baseDir)
		if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			logger.Error("server", "error", err)
			os.Exit(1)
		}
	}()

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	<-sig
	logger.Info("shutting down (running QEMU VMs stay alive and will be re-adopted by the reconciler)")
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutdownCancel()
	_ = httpSrv.Shutdown(shutdownCtx)
}
