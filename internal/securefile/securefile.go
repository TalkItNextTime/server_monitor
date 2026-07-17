// Package securefile provides protected state-directory and atomic-file operations.
//
// On Unix, directory and file permission checks reject group/world access and
// symlink races around atomic renames. On Windows, the same API surface is
// provided with best-effort regular-file checks suitable for developer hosts.
package securefile

import (
	"fmt"
	"os"
	"path/filepath"
)

// EnsureDir creates dir if needed and enforces platform-specific safety checks.
func EnsureDir(dir string) error {
	return ensureDir(dir)
}

// Save atomically writes data to dir/target with restricted permissions.
// A failed write must not replace a previously valid target file.
func Save(dir, target string, data []byte) error {
	return atomicSave(dir, target, data)
}

// Check verifies that path is an acceptable existing state file for this platform.
func Check(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	return checkFile(path, info)
}

// Read checks then reads dir/target.
func Read(dir, target string) ([]byte, error) {
	path := filepath.Join(dir, target)
	if err := Check(path); err != nil {
		return nil, fmt.Errorf("check: %w", err)
	}
	return os.ReadFile(path)
}
