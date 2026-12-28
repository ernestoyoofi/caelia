// Package webdist embeds the built Vite frontend (web/dist) into the Go
// binary, so a single executable serves both the API and the static SPA.
// The dist directory is populated at build time by `bun run build` in web/
// (frontend build job / Docker stage); .gitkeep keeps the embed valid on a
// fresh clone before the frontend has been built.
package webdist

import "embed"

//go:embed all:dist
var FS embed.FS
