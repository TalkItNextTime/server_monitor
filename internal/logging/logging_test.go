package logging

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestParseLevel(t *testing.T) {
	cases := map[string]Level{
		"debug": LevelDebug,
		"INFO":  LevelInfo,
		"warn":  LevelWarn,
		"error": LevelError,
		"":      LevelInfo,
	}
	for in, want := range cases {
		got, err := ParseLevel(in)
		if err != nil || got != want {
			t.Fatalf("ParseLevel(%q) = %v %v, want %v", in, got, err, want)
		}
	}
	if _, err := ParseLevel("nope"); err == nil {
		t.Fatal("expected error")
	}
}

func TestLoggerLevelFiltering(t *testing.T) {
	var buf bytes.Buffer
	log := New(LevelWarn, &buf)
	log.Debug("d", nil)
	log.Info("i", nil)
	log.Warn("w", nil)
	log.Error("e", errors.New("boom"), nil)
	out := buf.String()
	if strings.Contains(out, `"msg":"d"`) || strings.Contains(out, `"msg":"i"`) {
		t.Fatalf("debug/info should be filtered: %s", out)
	}
	if !strings.Contains(out, `"msg":"w"`) || !strings.Contains(out, `"msg":"e"`) {
		t.Fatalf("warn/error missing: %s", out)
	}
}

func TestLoggerJSONShapeAndRedaction(t *testing.T) {
	var buf bytes.Buffer
	log := New(LevelInfo, &buf)
	log.Info("hello", map[string]any{"master_key": "super-secret", "agent_id": "a1"})
	var rec map[string]any
	if err := json.Unmarshal(buf.Bytes(), &rec); err != nil {
		t.Fatal(err)
	}
	if rec["level"] != "info" || rec["msg"] != "hello" {
		t.Fatalf("shape: %#v", rec)
	}
	if rec["master_key"] != "[redacted]" {
		t.Fatalf("secret not redacted: %#v", rec)
	}
	if rec["agent_id"] != "a1" {
		t.Fatalf("agent_id lost: %#v", rec)
	}
	if _, ok := rec["ts"]; !ok {
		t.Fatal("missing ts")
	}
}

func TestErrorIncludesErrorString(t *testing.T) {
	var buf bytes.Buffer
	log := New(LevelError, &buf)
	log.Error("failed", errors.New("db locked"), map[string]any{"op": "migrate"})
	if !strings.Contains(buf.String(), `"error":"db locked"`) {
		t.Fatalf("missing error field: %s", buf.String())
	}
}

func TestLoggerRecursivelyRedactsSensitiveFields(t *testing.T) {
	var buf bytes.Buffer
	log := New(LevelInfo, &buf).With(map[string]any{
		"Client_Secret": "child-secret",
		"metrics":       map[string]any{"cpu_percent": 12.5},
	})
	log.Info("received", map[string]any{
		"ACCESS_TOKEN":        "top-token",
		"refresh_token":       "refresh-token",
		"enrollment_token":    "enrollment-token",
		"database_password":   "database-password",
		"authorization_token": "authorization-token",
		"normal_metric":       42,
		"nested": map[string]any{
			"Password":    "nested-password",
			"webhook-url": "https://hooks.example.com/secret",
			"cpu_percent": 99.1,
			"children": []any{
				map[string]any{"API_KEY": "array-key", "memory_bytes": 1024},
				map[string]string{"credential": "array-credential", "disk_bytes": "2048"},
			},
			"typed_children": []map[string]string{
				{"webhook_url": "https://hooks.example.com/typed", "network_bytes": "4096"},
			},
		},
	})

	var rec map[string]any
	if err := json.Unmarshal(buf.Bytes(), &rec); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{
		"Client_Secret",
		"ACCESS_TOKEN",
		"refresh_token",
		"enrollment_token",
		"database_password",
		"authorization_token",
	} {
		if rec[key] != "[redacted]" {
			t.Fatalf("%s = %#v, want redacted", key, rec[key])
		}
	}
	if rec["normal_metric"] != float64(42) {
		t.Fatalf("ordinary metric redacted or changed: %#v", rec["normal_metric"])
	}
	nested := rec["nested"].(map[string]any)
	if nested["Password"] != "[redacted]" || nested["webhook-url"] != "[redacted]" {
		t.Fatalf("nested secrets not redacted: %#v", nested)
	}
	if nested["cpu_percent"] != 99.1 {
		t.Fatalf("normal nested metric changed: %#v", nested)
	}
	children := nested["children"].([]any)
	first := children[0].(map[string]any)
	second := children[1].(map[string]any)
	if first["API_KEY"] != "[redacted]" || second["credential"] != "[redacted]" {
		t.Fatalf("slice secrets not redacted: %#v", children)
	}
	if first["memory_bytes"] != float64(1024) || second["disk_bytes"] != "2048" {
		t.Fatalf("slice metrics changed: %#v", children)
	}
	typedChildren := nested["typed_children"].([]any)
	typedChild := typedChildren[0].(map[string]any)
	if typedChild["webhook_url"] != "[redacted]" || typedChild["network_bytes"] != "4096" {
		t.Fatalf("typed slice redaction failed: %#v", typedChildren)
	}
	metrics := rec["metrics"].(map[string]any)
	if metrics["cpu_percent"] != 12.5 {
		t.Fatalf("With metrics changed: %#v", metrics)
	}
}

type credentials struct {
	RefreshToken string `json:"refresh_token"`
	APIKey       string `json:"api_key"`
	Host         string `json:"host"`
	Ignored      string `json:"-"`
}

type nestedCredentials struct {
	DatabasePassword string  `json:"database_password"`
	CPUPercent       float64 `json:"cpu_percent"`
}

func TestLoggerRedactsStructsAndPointers(t *testing.T) {
	var buf bytes.Buffer
	entries := []credentials{
		{RefreshToken: "refresh-one", APIKey: "key-one", Host: "host-one", Ignored: "do-not-output"},
		{RefreshToken: "refresh-two", APIKey: "key-two", Host: "host-two"},
	}
	pointerValue := &nestedCredentials{DatabasePassword: "db-password", CPUPercent: 41.5}
	fields := map[string]any{
		"entries": entries,
		"nested":  pointerValue,
	}

	New(LevelInfo, &buf).Info("struct test", fields)

	var rec map[string]any
	if err := json.Unmarshal(buf.Bytes(), &rec); err != nil {
		t.Fatal(err)
	}
	redactedEntries := rec["entries"].([]any)
	for _, raw := range redactedEntries {
		entry := raw.(map[string]any)
		if entry["refresh_token"] != "[redacted]" || entry["api_key"] != "[redacted]" {
			t.Fatalf("struct secrets not redacted: %#v", entry)
		}
		if entry["host"] == nil {
			t.Fatalf("normal struct field lost: %#v", entry)
		}
		if _, exists := entry["Ignored"]; exists {
			t.Fatalf("json:- field leaked: %#v", entry)
		}
	}
	nested := rec["nested"].(map[string]any)
	if nested["database_password"] != "[redacted]" || nested["cpu_percent"] != 41.5 {
		t.Fatalf("pointer struct redaction failed: %#v", nested)
	}

	// Logging must not mutate typed values supplied by the caller.
	if entries[0].RefreshToken != "refresh-one" || entries[0].APIKey != "key-one" || pointerValue.DatabasePassword != "db-password" {
		t.Fatalf("caller-owned structs mutated: entries=%#v pointer=%#v", entries, pointerValue)
	}
}

func TestLoggerRedactionDoesNotMutateCallerFields(t *testing.T) {
	var buf bytes.Buffer
	fields := map[string]any{"nested": map[string]any{"token": "original"}}
	New(LevelInfo, &buf).Info("test", fields)
	nested := fields["nested"].(map[string]any)
	if nested["token"] != "original" {
		t.Fatalf("caller fields mutated: %#v", fields)
	}
}
