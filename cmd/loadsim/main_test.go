package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestPercentilesNearestRank(t *testing.T) {
	// 1..100: nearest-rank percentile p of n items is the value at
	// ceil(p/100*n), 1-indexed.
	vals := make([]float64, 100)
	for i := range vals {
		vals[i] = float64(i + 1)
	}
	got := percentiles(vals, 50, 95, 99)
	want := []float64{50, 95, 99}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("percentile %d: got %v want %v", i, got[i], want[i])
		}
	}
}

func TestPercentilesSmallAndUnsorted(t *testing.T) {
	vals := []float64{30, 10, 20}
	got := percentiles(vals, 50, 100)
	if got[0] != 20 {
		t.Fatalf("p50 of {10,20,30}: got %v want 20", got[0])
	}
	if got[1] != 30 {
		t.Fatalf("p100: got %v want 30", got[1])
	}
	// Input must not be mutated (sort works on a copy).
	if vals[0] != 30 || vals[1] != 10 || vals[2] != 20 {
		t.Fatal("percentiles mutated its input")
	}
}

func TestPercentilesEmpty(t *testing.T) {
	got := percentiles(nil, 50, 95)
	for _, v := range got {
		if v != 0 {
			t.Fatalf("empty input must yield zeros, got %v", got)
		}
	}
}

func TestCredentialFileRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "creds.json")
	in := []agentCredential{
		{AgentID: "agt-1", Credential: "c1"},
		{AgentID: "agt-2", Credential: "c2"},
	}
	if err := saveCredentials(path, in); err != nil {
		t.Fatalf("save: %v", err)
	}
	out, err := loadCredentials(path)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if len(out) != len(in) {
		t.Fatalf("round trip length: got %d want %d", len(out), len(in))
	}
	for i := range in {
		if out[i] != in[i] {
			t.Fatalf("round trip[%d]: got %+v want %+v", i, out[i], in[i])
		}
	}
	if runtime.GOOS != "windows" {
		st, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if st.Mode().Perm() != 0o600 {
			t.Fatalf("credential file mode: got %o want 600", st.Mode().Perm())
		}
	}
	// File must be strict JSON array.
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var arr []map[string]string
	if err := json.Unmarshal(raw, &arr); err != nil {
		t.Fatalf("file is not a JSON array: %v", err)
	}
}

func TestLoadCredentialsRejectsInvalid(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "creds.json")
	if err := os.WriteFile(path, []byte(`[{"agent_id":"","credential":""}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadCredentials(path); err == nil {
		t.Fatal("expected error for empty agent_id/credential")
	}
}

func TestSummaryFailureClassification(t *testing.T) {
	agg := newAggregator()
	agg.record(sendResult{ok: true, latencyMS: 12})
	agg.record(sendResult{ok: false, class: failHTTP4xx, latencyMS: 5})
	agg.record(sendResult{ok: false, class: failDial, latencyMS: 0})
	s := agg.summary()
	if s.total != 3 || s.success != 1 {
		t.Fatalf("total/success: got %d/%d want 3/1", s.total, s.success)
	}
	if s.failures[failHTTP4xx] != 1 || s.failures[failDial] != 1 {
		t.Fatalf("failure classes: %+v", s.failures)
	}
}
