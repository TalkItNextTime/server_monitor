package buildinfo

import (
	"strings"
	"testing"
)

func TestStringNonemptyAndContainsFields(t *testing.T) {
	s := String()
	if s == "" {
		t.Fatal("String() returned empty")
	}
	for _, key := range []string{"version=", "commit=", "date="} {
		if !strings.Contains(s, key) {
			t.Fatalf("String() %q missing %q", s, key)
		}
	}
}

func TestDefaultVariables(t *testing.T) {
	if Version != "dev" {
		t.Fatalf("Version = %q, want dev", Version)
	}
	if Commit != "none" {
		t.Fatalf("Commit = %q, want none", Commit)
	}
	if Date != "unknown" {
		t.Fatalf("Date = %q, want unknown", Date)
	}
}
