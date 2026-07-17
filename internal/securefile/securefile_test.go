package securefile

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSaveReadRoundTrip(t *testing.T) {
	dir := t.TempDir()
	data := []byte("hello-state\n")
	if err := Save(dir, "state.json", data); err != nil {
		t.Fatal(err)
	}
	got, err := Read(dir, "state.json")
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(data) {
		t.Fatalf("got %q", got)
	}
	if err := Check(filepath.Join(dir, "state.json")); err != nil {
		t.Fatal(err)
	}
}

func TestEnsureDirRejectsFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "not-a-dir")
	if err := os.WriteFile(path, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := EnsureDir(path); err == nil {
		t.Fatal("expected error for file path")
	}
}
