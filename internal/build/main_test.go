package main

import (
	"path/filepath"
	"runtime"
	"testing"
)

func TestBinaryPathUsesHostExecutableSuffix(t *testing.T) {
	got := binaryPath("bin", "./cmd/server", "", "")
	want := filepath.Join("bin", "server")
	if runtime.GOOS == "windows" {
		want += ".exe"
	}
	if got != want {
		t.Fatalf("binaryPath() = %q, want %q", got, want)
	}
}

func TestBinaryPathUsesTargetAndNoWindowsSuffixForLinux(t *testing.T) {
	got := binaryPath("bin", "./cmd/agent", "linux", "amd64")
	want := filepath.Join("bin", "agent-linux-amd64")
	if got != want {
		t.Fatalf("binaryPath() = %q, want %q", got, want)
	}
}
