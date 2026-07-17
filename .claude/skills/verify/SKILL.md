---
name: verify
description: Verify server-monitor CLI changes at the binary surface.
---

1. Locate Go with `command -v go`; if unavailable, check common installed SDK locations or ask the operator to add Go to `PATH`.
2. Build host binaries with `go build -o bin/agent ./cmd/agent` and `go build -o bin/server ./cmd/server` (use `.exe` suffix on Windows if desired).
3. Drive the agent surface with `bin/agent --version`, `bin/agent run --help`, and `bin/agent run --state-dir <temp-dir>`.
4. For stored-identity/platform probes, create a temporary `identity.json` with mode 0600, invoke `agent run --state-dir`, capture stderr/exit, and delete the directory.
5. Full Linux collector/HTTPS runtime requires a Linux host and enrolled HTTPS fixture; Windows should return the Linux-only error after a valid identity is loaded.
