// Package buildinfo exposes linker-injected release metadata for binaries.
package buildinfo

import "fmt"

// Version is set at link time via -ldflags; defaults to "dev" for local builds.
var Version = "dev"

// Commit is the VCS revision at build time; defaults to "none".
var Commit = "none"

// Date is the build timestamp (RFC3339 or similar); defaults to "unknown".
var Date = "unknown"

// String returns a single-line summary suitable for --version output.
func String() string {
	return fmt.Sprintf("version=%s commit=%s date=%s", Version, Commit, Date)
}
