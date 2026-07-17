// Package e2e_test spins up the full server-monitor HTTP stack in-process and
// drives it through the same routes an agent or operator would use. These
// tests catch integration regressions that per-package tests miss.
package e2e_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/server-monitor/server-monitor/internal/protocol"
	"github.com/server-monitor/server-monitor/internal/server/adminapi"
	"github.com/server-monitor/server-monitor/internal/server/adminauth"
	"github.com/server-monitor/server-monitor/internal/server/enroll"
	httpserver "github.com/server-monitor/server-monitor/internal/server/http"
	"github.com/server-monitor/server-monitor/internal/server/ingest"
	"github.com/server-monitor/server-monitor/internal/server/store"
	"github.com/server-monitor/server-monitor/internal/server/stream"
)

type harness struct {
	t      *testing.T
	server *httptest.Server
	client *http.Client
	store  *store.Store
	enroll *enroll.Service
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "e2e.db")
	s, err := store.Open(dbPath)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })
	if err := s.Migrate(); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	mux := http.NewServeMux()
	httpserver.NewHealthHandler(s).Register(mux)
	enrSvc := &enroll.Service{Store: s}
	enroll.NewHandler(enrSvc).Register(mux)
	ingestSvc := &ingest.Service{Store: s}
	ingest.NewHandler(ingestSvc, s).Register(mux)
	stream.NewHandler(ingestSvc, s).Register(mux)
	adminAuth := adminauth.NewHandler(&adminauth.Service{Store: s}, adminauth.Options{SecureCookie: false})
	adminAuth.Register(mux)
	adminapi.NewHandler(&adminapi.Service{Store: s}, adminAuth).Register(mux)

	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return &harness{t: t, server: srv, client: srv.Client(), store: s, enroll: enrSvc}
}

// enrollAgent runs a full agent enrollment flow (token creation → POST /v1/agent/enroll).
func (h *harness) enrollAgent(t *testing.T, ctx context.Context, hostname string) (agentID, credential string, priv ed25519.PrivateKey) {
	t.Helper()
	rawToken, _, err := h.enroll.CreateBootstrapToken(ctx, "e2e", time.Hour)
	if err != nil {
		t.Fatalf("create token: %v", err)
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("keygen: %v", err)
	}
	body, _ := json.Marshal(protocol.EnrollmentRequest{
		Token:        rawToken,
		PublicKey:    base64.StdEncoding.EncodeToString(pub),
		Hostname:     hostname,
		OS:           "linux",
		Arch:         "amd64",
		AgentVersion: "e2e-1",
	})
	resp, err := h.client.Post(h.server.URL+"/v1/agent/enroll", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatalf("enroll POST: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		buf, _ := io.ReadAll(resp.Body)
		t.Fatalf("enroll expected 201, got %d: %s", resp.StatusCode, buf)
	}
	var out struct {
		AgentID    string `json:"agent_id"`
		Credential string `json:"credential"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if out.AgentID == "" || out.Credential == "" {
		t.Fatal("empty credentials in response")
	}
	return out.AgentID, out.Credential, priv
}

func TestEnrollmentSingleUse(t *testing.T) {
	h := newHarness(t)
	ctx := context.Background()

	rawToken, _, err := h.enroll.CreateBootstrapToken(ctx, "e2e", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	pub, _, _ := ed25519.GenerateKey(rand.Reader)
	body, _ := json.Marshal(protocol.EnrollmentRequest{
		Token:        rawToken,
		PublicKey:    base64.StdEncoding.EncodeToString(pub),
		Hostname:     "h",
		OS:           "linux",
		Arch:         "amd64",
		AgentVersion: "1",
	})
	// First enrollment succeeds.
	res, err := h.client.Post(h.server.URL+"/v1/agent/enroll", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201, got %d", res.StatusCode)
	}
	res.Body.Close()
	// Same token replay is rejected with a generic 401 to prevent enumeration.
	res, err = h.client.Post(h.server.URL+"/v1/agent/enroll", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 on replay, got %d", res.StatusCode)
	}
}

func TestEnrollmentExpiredToken(t *testing.T) {
	h := newHarness(t)
	ctx := context.Background()

	// Force expiry by using an already-expired TTL via direct store manipulation.
	rawToken, _, err := h.enroll.CreateBootstrapToken(ctx, "expired", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	// Update the token's expires_at to be far in the past.
	if _, err := h.store.DB().Exec(`UPDATE enrollment_tokens SET expires_at=?`, "2000-01-01T00:00:00Z"); err != nil {
		t.Fatal(err)
	}
	pub, _, _ := ed25519.GenerateKey(rand.Reader)
	body, _ := json.Marshal(protocol.EnrollmentRequest{
		Token:        rawToken,
		PublicKey:    base64.StdEncoding.EncodeToString(pub),
		Hostname:     "h",
		OS:           "linux",
		Arch:         "amd64",
		AgentVersion: "1",
	})
	res, err := h.client.Post(h.server.URL+"/v1/agent/enroll", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for expired token, got %d", res.StatusCode)
	}
}

func TestEnrollmentBadPublicKey(t *testing.T) {
	h := newHarness(t)
	ctx := context.Background()
	rawToken, _, err := h.enroll.CreateBootstrapToken(ctx, "bad", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(protocol.EnrollmentRequest{
		Token:        rawToken,
		PublicKey:    "not-base64!",
		Hostname:     "h",
		OS:           "linux",
		Arch:         "amd64",
		AgentVersion: "1",
	})
	res, err := h.client.Post(h.server.URL+"/v1/agent/enroll", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode < 400 || res.StatusCode >= 500 {
		t.Fatalf("expected 4xx for malformed key, got %d", res.StatusCode)
	}
}

// Helper: constructs an authenticated MetricBatch POST.
func (h *harness) postMetrics(t *testing.T, agentID, credential string, batch protocol.MetricBatch) *http.Response {
	t.Helper()
	body, err := json.Marshal(batch)
	if err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest("POST", h.server.URL+"/v1/agent/metrics", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", fmt.Sprintf("Agent %s:%s", agentID, credential))
	res, err := h.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

// makeBatch fills a MetricBatch that satisfies protocol validation.
func makeBatch(agentID string, ts time.Time) protocol.MetricBatch {
	return protocol.MetricBatch{
		ProtocolVersion: 1,
		AgentID:         agentID,
		Timestamp:       ts.UTC(),
		Sequence:        1,
		CPU:             protocol.CPUMetrics{UsagePercent: 10, CoreCount: 4},
		Memory:          protocol.MemoryMetrics{TotalBytes: 1024, UsedBytes: 512, AvailableBytes: 512, UsagePercent: 50},
		Load:            protocol.LoadMetrics{Load1: 0.1, Load5: 0.1, Load15: 0.1},
		UptimeSeconds:   3600,
		ProcessCount:    50,
	}
}
