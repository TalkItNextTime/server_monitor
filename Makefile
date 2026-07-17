.PHONY: test build build-linux clean web-install web-test web-build web-typecheck

GO ?= go
LDFLAGS ?= -s -w
VERSION ?= dev
COMMIT ?= none
DATE ?= unknown
BIN_DIR ?= bin
LDFLAGS_FULL = $(LDFLAGS) -X github.com/server-monitor/server-monitor/internal/buildinfo.Version=$(VERSION) -X github.com/server-monitor/server-monitor/internal/buildinfo.Commit=$(COMMIT) -X github.com/server-monitor/server-monitor/internal/buildinfo.Date=$(DATE)

test:
	$(GO) test ./...

web-install:
	cd web && npm install

web-test:
	cd web && npm test

web-typecheck:
	cd web && npm run typecheck

web-build:
	cd web && npm run build

# Go invokes its portable toolchain via `go run`; this works with GNU Make on Windows,
# Linux, and macOS without shell-specific mkdir, rm, or inline environment assignments.
build:
	$(GO) run ./internal/build -out $(BIN_DIR) -ldflags "$(LDFLAGS_FULL)" -- ./cmd/server ./cmd/agent

# Production artifacts are Linux amd64. The helper applies target OS and architecture
# through Go's os/exec API, avoiding POSIX-only environment prefixes on Windows.
build-linux:
	$(GO) run ./internal/build -out $(BIN_DIR) -goos linux -goarch amd64 -ldflags "$(LDFLAGS_FULL)" -- ./cmd/server ./cmd/agent

clean:
	$(GO) run ./internal/build -clean -out $(BIN_DIR)
