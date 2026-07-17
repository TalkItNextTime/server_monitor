// Package webui embeds the operator SPA and serves it from the control-plane binary.
//
// Build order:
//  1. `cd web && npm run build` produces web/dist and copies into internal/webui/dist
//  2. `go build ./cmd/server` embeds dist/* via go:embed
//
// A minimal placeholder dist/ is checked in so `go test ./...` succeeds before npm build.
package webui

import (
	"embed"
	"errors"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
)

// DistFS is the embedded SPA root (contents of the dist directory).
//
//go:embed all:dist
var DistFS embed.FS

// content is dist/* rooted at the dist folder for cleaner lookups.
var content fs.FS

func init() {
	sub, err := fs.Sub(DistFS, "dist")
	if err != nil {
		// Keep DistFS as-is; Open paths will include "dist/" prefix fallback in handler.
		content = DistFS
		return
	}
	content = sub
}

// Handler serves the SPA. API and health routes must be registered on the mux
// before this handler; unknown non-file paths fall back to index.html.
// API-looking paths that reach this handler return 404 JSON (do not swallow API 404s).
type Handler struct{}

// Register mounts the SPA at "/" (catch-all). Register after API routes.
func (h *Handler) Register(mux *http.ServeMux) {
	mux.Handle("/", h)
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	reqPath := r.URL.Path
	if reqPath == "" {
		reqPath = "/"
	}

	// Never intercept API / agent / health endpoints if they fall through.
	if isReservedAPIPath(reqPath) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_, _ = io.WriteString(w, `{"error":"not_found","message":"not found"}`+"\n")
		return
	}

	name := strings.TrimPrefix(path.Clean(reqPath), "/")
	if name == "." || name == "" {
		h.serveIndex(w, r)
		return
	}

	f, err := content.Open(name)
	if err == nil {
		defer f.Close()
		st, statErr := f.Stat()
		if statErr == nil && !st.IsDir() {
			h.serveFile(w, r, name, f, st)
			return
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}

	// SPA fallback for client routes (no file extension → index.html).
	if path.Ext(name) == "" {
		h.serveIndex(w, r)
		return
	}

	http.NotFound(w, r)
}

func (h *Handler) serveIndex(w http.ResponseWriter, r *http.Request) {
	f, err := content.Open("index.html")
	if err != nil {
		http.Error(w, "ui not embedded", http.StatusInternalServerError)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		http.Error(w, "ui not embedded", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	http.ServeContent(w, r, "index.html", st.ModTime(), f.(io.ReadSeeker))
}

func (h *Handler) serveFile(w http.ResponseWriter, r *http.Request, name string, f fs.File, st fs.FileInfo) {
	if strings.HasPrefix(name, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else if name == "index.html" {
		w.Header().Set("Cache-Control", "no-cache")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=3600")
	}
	if ctype := mime.TypeByExtension(path.Ext(name)); ctype != "" {
		w.Header().Set("Content-Type", ctype)
	}
	rs, ok := f.(io.ReadSeeker)
	if !ok {
		w.WriteHeader(http.StatusOK)
		_, _ = io.Copy(w, f)
		return
	}
	http.ServeContent(w, r, path.Base(name), st.ModTime(), rs)
}

func isReservedAPIPath(p string) bool {
	if p == "/healthz" || p == "/readyz" {
		return true
	}
	if strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/v1/") || strings.HasPrefix(p, "/public/") {
		return true
	}
	return false
}
