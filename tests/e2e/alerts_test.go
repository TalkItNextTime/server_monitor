// Alert-path end-to-end coverage: ingest-driven rule evaluation, resolve
// events, webhook delivery of the rendered Markdown, and firing throttle.
package e2e_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/server-monitor/server-monitor/internal/protocol"
	"github.com/server-monitor/server-monitor/internal/server/alerts"
	"github.com/server-monitor/server-monitor/internal/server/notify"
	"github.com/server-monitor/server-monitor/internal/server/store"
)

// alertHarness wires the alert engine into ingest the way cmd/server does.
type alertHarness struct {
	*harness
	engine *alerts.Engine
}

func newAlertHarness(t *testing.T) *alertHarness {
	h := newHarness(t)
	engine := &alerts.Engine{
		Store:  h.store,
		Config: alerts.DefaultRuleConfig(),
	}
	t.Cleanup(engine.Close)
	return &alertHarness{harness: h, engine: engine}
}

// feed evaluates one batch through the engine exactly as the AfterIngest hook does.
func (ah *alertHarness) feed(t *testing.T, agentID string, batch protocol.MetricBatch) {
	t.Helper()
	if err := ah.engine.EvaluateBatch(context.Background(), agentID, &batch, true); err != nil {
		t.Fatalf("evaluate: %v", err)
	}
}

func (ah *alertHarness) events(t *testing.T) []store.AlertEvent {
	t.Helper()
	evs, err := ah.engine.ListDeliveryCandidates(context.Background(), 100)
	if err != nil {
		t.Fatalf("list events: %v", err)
	}
	return evs
}

func TestCPUFiringAndResolvedViaIngest(t *testing.T) {
	ah := newAlertHarness(t)
	ctx := context.Background()
	agentID, credential, _ := ah.enrollAgent(t, ctx, "alert-host")

	// Sustained >90% CPU across more than the 5-minute sustain window.
	base := time.Now().UTC().Add(-10 * time.Minute)
	for i := 0; i <= 6; i++ {
		batch := makeBatch(agentID, base.Add(time.Duration(i)*time.Minute))
		batch.Sequence = uint64(i + 1)
		batch.CPU.UsagePercent = 96
		// Drive the real HTTP ingest, then the engine hook (mirrors production).
		ah.mustPost(t, agentID, credential, batch, http.StatusAccepted)
		ah.feed(t, agentID, batch)
	}

	var firing *store.AlertEvent
	for _, ev := range ah.events(t) {
		if ev.RuleID == "cpu" && ev.EventType == store.AlertEventFiring {
			e := ev
			firing = &e
		}
	}
	if firing == nil {
		t.Fatal("expected a cpu firing event after sustained high CPU")
	}

	// Recovery: below threshold resolves with exactly one resolved event.
	rec := makeBatch(agentID, base.Add(8*time.Minute))
	rec.Sequence = 100
	rec.CPU.UsagePercent = 20
	ah.mustPost(t, agentID, credential, rec, http.StatusAccepted)
	ah.feed(t, agentID, rec)

	resolved := 0
	for _, ev := range ah.events(t) {
		if ev.RuleID == "cpu" && ev.EventType == store.AlertEventResolved {
			resolved++
		}
	}
	if resolved != 1 {
		t.Fatalf("expected exactly 1 cpu resolved event, got %d", resolved)
	}
}

func TestFiringRepeatThrottle(t *testing.T) {
	ah := newAlertHarness(t)
	ctx := context.Background()
	agentID, _, _ := ah.enrollAgent(t, ctx, "throttle-host")

	// Two full sustain windows back-to-back stay within the 15-minute dedupe
	// window, so only one firing event may be recorded.
	base := time.Now().UTC().Add(-14 * time.Minute)
	for i := 0; i <= 12; i++ {
		batch := makeBatch(agentID, base.Add(time.Duration(i)*time.Minute))
		batch.Sequence = uint64(i + 1)
		batch.CPU.UsagePercent = 95
		ah.feed(t, agentID, batch)
	}
	firing := 0
	for _, ev := range ah.events(t) {
		if ev.RuleID == "cpu" && ev.EventType == store.AlertEventFiring {
			firing++
		}
	}
	if firing != 1 {
		t.Fatalf("dedupe window must keep firing events at 1, got %d", firing)
	}
}

func TestWebhookDeliveryGenericPayload(t *testing.T) {
	ah := newAlertHarness(t)
	ctx := context.Background()
	agentID, _, _ := ah.enrollAgent(t, ctx, "webhook-host")

	// Sustained high CPU to enqueue one firing event.
	base := time.Now().UTC().Add(-8 * time.Minute)
	for i := 0; i <= 6; i++ {
		batch := makeBatch(agentID, base.Add(time.Duration(i)*time.Minute))
		batch.Sequence = uint64(i + 1)
		batch.CPU.UsagePercent = 97
		ah.feed(t, agentID, batch)
	}

	// Mock webhook receiver captures the generic JSON payload.
	var mu sync.Mutex
	var payloads []map[string]any
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		var m map[string]any
		_ = json.Unmarshal(data, &m)
		mu.Lock()
		payloads = append(payloads, m)
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer sink.Close()

	key := make([]byte, 32)
	cipher, err := notify.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	svc := notify.NewService(ah.store, cipher, nil)
	if _, err := svc.CreateChannel(ctx, notify.CreateChannelInput{
		Name:    "e2e-sink",
		Kind:    "generic",
		URL:     sink.URL,
		Enabled: true,
	}, "e2e"); err != nil {
		t.Fatalf("create channel: %v", err)
	}

	delivered, err := svc.DeliverEvents(ctx, "e2e-owner", 32)
	if err != nil {
		t.Fatalf("deliver: %v", err)
	}
	if delivered == 0 {
		t.Fatal("expected at least one delivered event")
	}

	mu.Lock()
	defer mu.Unlock()
	if len(payloads) == 0 {
		t.Fatal("webhook sink received no payloads")
	}
	found := false
	for _, p := range payloads {
		md, _ := p["markdown"].(string)
		title, _ := p["title"].(string)
		state, _ := p["state"].(string)
		// Target the CPU firing payload specifically; an offline event may also
		// fire for this host and must not satisfy the assertion.
		if state == "firing" && md != "" && title != "" && containsAll(md, "cpu", "webhook-host") {
			found = true
		}
	}
	if !found {
		t.Fatalf("no cpu firing payload with markdown+title, got: %+v", payloads)
	}

	// Delivered events must not be re-claimed on the next cycle.
	again, err := svc.DeliverEvents(ctx, "e2e-owner", 32)
	if err != nil {
		t.Fatalf("second deliver: %v", err)
	}
	if again != 0 {
		t.Fatalf("delivered events were re-claimed: %d", again)
	}
}

func containsAll(s string, subs ...string) bool {
	for _, sub := range subs {
		if !containsFold(s, sub) {
			return false
		}
	}
	return true
}

func containsFold(s, sub string) bool {
	l, ls := len(s), len(sub)
	if ls == 0 {
		return true
	}
	for i := 0; i+ls <= l; i++ {
		if equalFold(s[i:i+ls], sub) {
			return true
		}
	}
	return false
}

func equalFold(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := 0; i < len(a); i++ {
		ca, cb := a[i], b[i]
		if 'A' <= ca && ca <= 'Z' {
			ca += 'a' - 'A'
		}
		if 'A' <= cb && cb <= 'Z' {
			cb += 'a' - 'A'
		}
		if ca != cb {
			return false
		}
	}
	return true
}
