// Metrics-path end-to-end coverage: HTTPS ingest, WSS ingest, idempotency,
// query-range guards, and revocation, all through the public HTTP surface.
package e2e_test

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/server-monitor/server-monitor/internal/protocol"
	"github.com/server-monitor/server-monitor/internal/server/stream"
)

// mustPost asserts a metrics POST lands with the wanted status and returns the body.
func (h *harness) mustPost(t *testing.T, agentID, credential string, batch protocol.MetricBatch, want int) string {
	t.Helper()
	res := h.postMetrics(t, agentID, credential, batch)
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 16<<10))
	if res.StatusCode != want {
		t.Fatalf("metrics POST: expected %d, got %d: %s", want, res.StatusCode, data)
	}
	return string(data)
}

func TestMetricsHTTPSThenQuery(t *testing.T) {
	h := newHarness(t)
	ctx := context.Background()
	agentID, credential, _ := h.enrollAgent(t, ctx, "metrics-host")

	base := time.Now().UTC().Add(-3 * time.Minute)
	for i := 0; i < 3; i++ {
		batch := makeBatch(agentID, base.Add(time.Duration(i)*time.Minute))
		batch.Sequence = uint64(i + 1)
		batch.CPU.UsagePercent = float64(10 * (i + 1))
		h.mustPost(t, agentID, credential, batch, http.StatusAccepted)
	}

	admin := h.loginAdmin(t)
	// Fleet list must reflect the latest sample without scanning history.
	var fleet struct {
		Agents []struct {
			ID     string `json:"id"`
			Latest *struct {
				CPUUsagePercent float64 `json:"cpu_usage_percent"`
			} `json:"latest"`
		} `json:"agents"`
	}
	admin.getJSON(t, "/api/v1/admin/agents", &fleet)
	if len(fleet.Agents) != 1 || fleet.Agents[0].ID != agentID {
		t.Fatalf("fleet: %+v", fleet)
	}
	if fleet.Agents[0].Latest == nil || fleet.Agents[0].Latest.CPUUsagePercent != 30 {
		t.Fatalf("latest snapshot should be last batch (cpu=30): %+v", fleet.Agents[0].Latest)
	}

	// History query returns the ingested series.
	from := base.Add(-time.Minute).Format(time.RFC3339)
	to := time.Now().UTC().Format(time.RFC3339)
	var hist struct {
		Points []struct {
			TS  string   `json:"ts"`
			CPU *float64 `json:"cpu_usage_percent"`
		} `json:"points"`
	}
	admin.getJSON(t, "/api/v1/admin/agents/"+agentID+"/metrics?from="+from+"&to="+to+"&step=15s", &hist)
	if len(hist.Points) != 3 {
		t.Fatalf("expected 3 points, got %d", len(hist.Points))
	}
}

func TestMetricsWSSIngest(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	agentID, credential, _ := h.enrollAgent(t, ctx, "wss-host")

	wsURL := "ws" + strings.TrimPrefix(h.server.URL, "http") + "/v1/agent/stream"
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPClient: h.client,
		HTTPHeader: http.Header{"Authorization": {"Agent " + agentID + ":" + credential}},
	})
	if err != nil {
		t.Fatalf("dial stream: %v", err)
	}
	defer conn.CloseNow()

	// Server sends the non-executable config hint before any acks.
	var hint stream.ConfigHint
	if err := wsjson.Read(ctx, conn, &hint); err != nil {
		t.Fatalf("read hint: %v", err)
	}
	if hint.Type != stream.ConfigHintType {
		t.Fatalf("hint type: %q", hint.Type)
	}

	base := time.Now().UTC().Add(-time.Minute)
	for i := 0; i < 2; i++ {
		batch := makeBatch(agentID, base.Add(time.Duration(i)*15*time.Second))
		batch.Sequence = uint64(i + 1)
		if err := wsjson.Write(ctx, conn, batch); err != nil {
			t.Fatalf("write batch %d: %v", i, err)
		}
		var ack map[string]any
		if err := wsjson.Read(ctx, conn, &ack); err != nil {
			t.Fatalf("read ack %d: %v", i, err)
		}
		if ack["status"] != "accepted" {
			t.Fatalf("ack %d: %v", i, ack)
		}
	}
	_ = conn.Close(websocket.StatusNormalClosure, "done")

	admin := h.loginAdmin(t)
	var fleet struct {
		Agents []struct {
			ID       string `json:"id"`
			LastSeen string `json:"last_seen_at"`
		} `json:"agents"`
	}
	admin.getJSON(t, "/api/v1/admin/agents", &fleet)
	if len(fleet.Agents) != 1 || fleet.Agents[0].LastSeen == "" {
		t.Fatalf("agent not visible after WSS ingest: %+v", fleet)
	}
}

func TestMetricsIdempotentDuplicate(t *testing.T) {
	h := newHarness(t)
	ctx := context.Background()
	agentID, credential, _ := h.enrollAgent(t, ctx, "dup-host")

	ts := time.Now().UTC().Add(-time.Minute).Truncate(time.Second)
	first := makeBatch(agentID, ts)
	first.CPU.UsagePercent = 42
	h.mustPost(t, agentID, credential, first, http.StatusAccepted)

	dup := makeBatch(agentID, ts)
	dup.CPU.UsagePercent = 99 // must NOT replace the stored payload
	h.mustPost(t, agentID, credential, dup, http.StatusAccepted)

	admin := h.loginAdmin(t)
	from := ts.Add(-time.Minute).Format(time.RFC3339)
	to := ts.Add(time.Minute).Format(time.RFC3339)
	var hist struct {
		Points []struct {
			CPU *float64 `json:"cpu_usage_percent"`
		} `json:"points"`
	}
	admin.getJSON(t, "/api/v1/admin/agents/"+agentID+"/metrics?from="+from+"&to="+to+"&step=15s", &hist)
	if len(hist.Points) != 1 {
		t.Fatalf("duplicate timestamp created extra history rows: %d", len(hist.Points))
	}
	if hist.Points[0].CPU == nil || *hist.Points[0].CPU != 42 {
		t.Fatalf("duplicate overwrote payload: cpu=%v", hist.Points[0].CPU)
	}
}

func TestQueryRangeLimits(t *testing.T) {
	h := newHarness(t)
	ctx := context.Background()
	agentID, _, _ := h.enrollAgent(t, ctx, "range-host")
	admin := h.loginAdmin(t)

	now := time.Now().UTC()
	cases := []struct {
		name string
		qs   string
	}{
		{"range beyond 7 days", fmt.Sprintf("from=%s&to=%s",
			now.Add(-8*24*time.Hour).Format(time.RFC3339), now.Format(time.RFC3339))},
		{"to before from", fmt.Sprintf("from=%s&to=%s",
			now.Format(time.RFC3339), now.Add(-time.Hour).Format(time.RFC3339))},
		{"malformed from", "from=not-a-time"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			status, body := admin.get(t, "/api/v1/admin/agents/"+agentID+"/metrics?"+tc.qs)
			if status != http.StatusBadRequest {
				t.Fatalf("expected 400, got %d: %s", status, body)
			}
			if !strings.Contains(body, "invalid_query") {
				t.Fatalf("expected invalid_query error code: %s", body)
			}
		})
	}
}

func TestRevokedAgentStopsIngest(t *testing.T) {
	h := newHarness(t)
	ctx := context.Background()
	agentID, credential, _ := h.enrollAgent(t, ctx, "revoke-host")

	h.mustPost(t, agentID, credential, makeBatch(agentID, time.Now().UTC()), http.StatusAccepted)

	admin := h.loginAdmin(t)
	status, body := admin.post(t, "/api/v1/admin/agents/"+agentID+"/revoke", "{}")
	if status != http.StatusOK && status != http.StatusNoContent {
		t.Fatalf("revoke: %d %s", status, body)
	}

	next := makeBatch(agentID, time.Now().UTC().Add(time.Second))
	got := h.postMetrics(t, agentID, credential, next)
	defer got.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(got.Body, 16<<10))
	if got.StatusCode != http.StatusUnauthorized {
		t.Fatalf("post-revoke ingest must 401, got %d: %s", got.StatusCode, data)
	}
	if !strings.Contains(string(data), "agent_revoked") {
		t.Fatalf("expected agent_revoked error code, got: %s", data)
	}
}
