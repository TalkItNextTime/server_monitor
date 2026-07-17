package webui

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestServeIndexNoCache(t *testing.T) {
	h := &Handler{}
	mux := http.NewServeMux()
	h.Register(mux)

	rr := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	mux.ServeHTTP(rr, req)
	if rr.Code != 200 {
		t.Fatalf("code=%d body=%s", rr.Code, rr.Body.String())
	}
	if ct := rr.Header().Get("Content-Type"); !strings.Contains(ct, "text/html") {
		t.Fatalf("content-type=%q", ct)
	}
	if cc := rr.Header().Get("Cache-Control"); cc != "no-cache" {
		t.Fatalf("cache-control=%q", cc)
	}
	body, _ := io.ReadAll(rr.Body)
	if !strings.Contains(string(body), "root") && !strings.Contains(string(body), "server-monitor") {
		t.Fatalf("unexpected body %q", string(body))
	}
}

func TestSPAFallback(t *testing.T) {
	h := &Handler{}
	rr := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/agents/abc", nil)
	h.ServeHTTP(rr, req)
	if rr.Code != 200 {
		t.Fatalf("code=%d", rr.Code)
	}
	if cc := rr.Header().Get("Cache-Control"); cc != "no-cache" {
		t.Fatalf("cache-control=%q", cc)
	}
}

func TestDoesNotSwallowAPI404(t *testing.T) {
	h := &Handler{}
	rr := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/admin/missing", nil)
	h.ServeHTTP(rr, req)
	if rr.Code != 404 {
		t.Fatalf("code=%d", rr.Code)
	}
	if !strings.Contains(rr.Body.String(), "not_found") {
		t.Fatalf("body=%s", rr.Body.String())
	}
	if ct := rr.Header().Get("Content-Type"); !strings.Contains(ct, "application/json") {
		t.Fatalf("content-type=%q", ct)
	}
}

func TestReservedPublicPrefix(t *testing.T) {
	if !isReservedAPIPath("/public/v1/nodes") {
		t.Fatal("/public/v1/nodes should be reserved")
	}
	// Bare /public (no trailing slash) is not an API path; SPA may serve it.
	if isReservedAPIPath("/public") {
		t.Fatal("/public should not be reserved")
	}
	h := &Handler{}
	rr := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/public/v1/missing", nil)
	h.ServeHTTP(rr, req)
	if rr.Code != 404 {
		t.Fatalf("code=%d", rr.Code)
	}
	if !strings.Contains(rr.Body.String(), "not_found") {
		t.Fatalf("body=%s", rr.Body.String())
	}
}

func TestAssetCacheImmutableWhenPresent(t *testing.T) {
	// placeholder dist may not have assets/; verify header helper path via missing file 404
	h := &Handler{}
	rr := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/assets/app.js", nil)
	h.ServeHTTP(rr, req)
	if rr.Code != 404 {
		// If a real build embedded an asset, still ensure immutable if served.
		if rr.Code == 200 {
			if cc := rr.Header().Get("Cache-Control"); !strings.Contains(cc, "immutable") {
				t.Fatalf("cache-control=%q", cc)
			}
			return
		}
		t.Fatalf("code=%d", rr.Code)
	}
}
