# Testing

See also: [README](../README.md), [Makefile](../Makefile).

## Requirements

- **Go 1.24+** on developer host (Windows, Linux, or macOS).
- Production binaries target **Linux**; CI should run `go test ./...` on Linux.

## Unit tests

```bash
go test ./...
# or
make test
```

Current coverage includes:

- `internal/buildinfo`: default vars and non-empty `String()`.
- `internal/config`: defaults, precedence, supported flat YAML parsing, and URL/key/interval validation.
- `internal/logging`: JSON shape, levels, child fields, and common secret-key redaction.
- `internal/server/store`: SQLite pragmas, migrations, required tables (including `admin_sessions`), foreign-key enforcement, agent metric persistence, admin create-once/sessions/audit.
- `internal/server/http`: health and ready states via `httptest`.
- `internal/protocol`: versioned enrollment and metric validation.
- `internal/server/auth`: exact agent authorization parsing, Argon2id credential/password verification, opaque session token hashing.
- `internal/server/adminauth`: status/login/session/logout, cookie attributes, hash-only DB storage, generic failure, direct-peer rate limit (no XFF trust), session expiry, admin middleware rejects agent header/no cookie, double-submit CSRF cookie/header/hash missing/wrong/correct, concurrent non-rotating session probes, logout revoke, 64 KiB body limits/unknown fields, no secrets in responses/audit.
- `internal/server/adminapi`: admin auth required, agent Authorization rejected, list uses metric_latest without history, malformed latest/detail 404, history defaults/range/step/max points/full-range streaming downsample with >10k dense raw rows/malformed omit, enrollment token raw-once + CSRF + audit without token, revoke idempotent + audit, logout-before-write rejected transactionally, JSON body limits.
- `internal/server/retention` / store retention: exact cutoff (strictly older than now−7d), batch size, metric_latest untouched.
- `internal/server/metricsparse`: partial parse of stored payloads without panic.
- `internal/server/enroll`: first-use enrollment, repeated/expired token rejection, malformed JSON, and 512 KiB body limit.
- `internal/server/ingest`: authentication/revocation/identity checks, idempotent historical samples, non-regressing latest samples, future timestamp skew rejection, malformed JSON, and body limits.
- `internal/webui`: embedded SPA index/no-cache, SPA fallback, reserved API paths not rewritten to HTML.
- `cmd/server`: command dispatch, `init-admin` one-time/concurrency with injectable stdin, and testable `serve` configuration construction.
- `internal/agent/identity`: atomic identity save/load, Unix permission checks, corruption handling, and secret redaction in `String`/errors.
- `internal/agent/enroll`: client success path, non-HTTPS rejection, invalid status, oversize/malformed responses, context cancel, and no secret leakage in errors.
- `internal/agent/collect`: fixture-root CPU deltas (including guest-counter exclusion), memory (MemAvailable + fallback), load/uptime/process count, mount escaping/pseudo exclusion/statfs partial errors and overflow rejection, NIC cumulative totals/rates/rollback/loopback exclusion, per-sysfs-field error reporting, bounds, and `protocol.ValidateMetricBatch` on assembled batches (no live host `/proc` dependency).
- `internal/agent/transport`: HTTPS metrics client auth/body/status classification, 64 KiB response limit, no secret leakage; bounded queue max-2/drop-oldest/order; retry/backoff/cancel; permanent drop continues; revoked stop; **WSS preferred path, 3-failure HTTPS fallback, automatic WSS recovery, queue still capacity 2**.
- `internal/server/stream`: agent WSS auth before upgrade, ingest via shared service, identity mismatch, malformed JSON, ping session health, config_hint shape (non-executable), no credential leakage.
- `cmd/agent`: enroll flag parsing (`--token` / `--token-stdin` conflict, env token), already-enrolled / `--force`, HTTPS requirement, and success output without credentials; `run` identity missing/mismatch, Linux-only guard, revoked exit, collector+transport integration with injected interfaces.

## Frontend (web/)

```bash
cd web
npm install
npm run typecheck
npm test
npm run build   # also copies dist into internal/webui/dist for go:embed
```

Coverage includes:

- API client: `credentials: 'include'`, `sm_csrf` → `X-CSRF-Token`, typed errors, global 401 handler.
- Login: uninitialized CLI guidance, generic invalid credentials, successful redirect.
- Fleet: empty state, search/status filters, text status labels.
- Enrollment token shown once with `--token-stdin` snippet.
- Agent detail: chart table toggle, revoke hostname confirmation + CSRF.
- Palette: chart series colors validated with the dataviz `validate_palette.js` script (RX/TX `#2a78d6`/`#eb6834` light, `#3987e5`/`#d95926` dark).

A minimal placeholder `internal/webui/dist` is checked in so `go test ./...` passes before the first `npm run build`. After a real UI build, re-run Go tests to exercise the embedded assets.

## Build smoke

```bash
make build
# Or without Make (create the output directory first):
mkdir -p bin
go build -o bin/server ./cmd/server
go build -o bin/agent ./cmd/agent
```

On Windows this produces `.exe` binaries. The deployment runtime target is Linux; `make build-linux` produces Linux/amd64 artifacts.

## Manual server checks

First build host binaries with `make build`. The server requires an explicit config file, so begin with a copy of `deploy/examples/server.yaml` and set a writable `db_path` for the current host.

**Linux/macOS shell:**

```bash
./bin/server --version      # exit 0, prints version= commit= date=
./bin/server                # exit 1, usage
./bin/server unknown        # exit 1
./bin/server serve          # exit 2: --config required
printf '%s' 'your-long-password' | ./bin/server init-admin --config ./server.yaml --password-stdin
./bin/server serve --config ./server.yaml
curl http://127.0.0.1:8080/healthz  # {"status":"ok"}
curl http://127.0.0.1:8080/readyz   # {"status":"ready"}
curl http://127.0.0.1:8080/api/v1/auth/status  # {"initialized":true}
```

**Windows PowerShell:**

```powershell
.\bin\server.exe --version # exit 0, prints version= commit= date=
.\bin\server.exe           # exit 1, usage
.\bin\server.exe unknown   # exit 1
.\bin\server.exe serve     # exit 2: --config required
"your-long-password" | .\bin\server.exe init-admin --config .\server.yaml --password-stdin
.\bin\server.exe serve --config .\server.yaml
Invoke-RestMethod http://127.0.0.1:8080/healthz
Invoke-RestMethod http://127.0.0.1:8080/readyz
Invoke-RestMethod http://127.0.0.1:8080/api/v1/auth/status
```

`agent run` is covered by unit tests with injected collectors/senders (no live host `/proc`). Server ingress and admin auth are exercised end-to-end with `httptest` and a temporary SQLite database.

## OpenAPI

Validate [api/openapi.yaml](api/openapi.yaml) with:

```bash
npx @redocly/cli lint docs/api/openapi.yaml
```

(Optional; not required for `go test`.)

## Acceptance

### End-to-end suites

`tests/e2e` boots the full HTTP stack in-process (real mux, temp SQLite, real
handlers) and exercises:

- **Enrollment** (`enrollment_test.go`): single-use tokens, replay rejection,
  expired tokens, malformed public keys.
- **Metrics** (`metrics_test.go`): HTTPS ingest → fleet list (`metric_latest`)
  → history query; WSS stream ingest (config hint, per-batch acks);
  duplicate `(agent_id, timestamp)` idempotency (single history row, first
  payload preserved); query-range guards (>7 d, inverted, malformed → 400
  `invalid_query`); revoked agents rejected with `401 agent_revoked`.
- **Alerts** (`alerts_test.go`): CPU pending→firing after the 5-minute sustain,
  exactly one resolved event on recovery, 15-minute dedupe throttle, and
  webhook delivery of the rendered Markdown (generic channel, mock sink,
  no re-claim after delivery).

```bash
go test ./tests/e2e -count=1 -v
```

### Browser E2E (Playwright)

`web/e2e` drives the real operator SPA in headless Chromium against the Go
server binary (SPA embedded) with a seeded SQLite database. `global-setup.ts`
builds the server, initializes the admin, enrolls one agent, and ingests a
metric sample; `global-teardown.ts` stops the server and removes the temp
workspace. Specs cover: unauthenticated redirect to `/login`, wrong-password
error, successful login landing on the fleet, opening agent detail, and the
CPU/memory/disk/network panels rendering.

```bash
cd web
npm ci
npx playwright install chromium   # once, if the browser cache is empty
SM_GO=/path/to/go npm run test:e2e
```

### Capacity: loadsim

`cmd/loadsim` simulates a fleet against a running server. Enrollment tokens
are single-use, so provide one per agent (comma-separated); the tool saves
credentials for reuse and honors the enrollment endpoint's per-IP rate limit
(10/min) by retrying 429s.

```bash
# First run: enroll and save credentials (tokens created via the admin API).
loadsim --server http://127.0.0.1:8080 --agents 100 --interval 15s \
        --duration 10m --credential-file ./loadsim-creds.json \
        --enroll-token "tok1,tok2,...,tok100"

# Later runs reuse the credential file; --transport wss exercises the stream path.
loadsim --server http://127.0.0.1:8080 --agents 100 --interval 15s \
        --duration 10m --credential-file ./loadsim-creds.json --transport wss
```

The summary reports totals, failure classes, p50/p95/p99/max latency,
throughput, and process memory.

### Measured results

Target: 100 agents at the 10 s default sample interval with p95 ingest latency
< 200 ms, each agent also reporting 5 TCP probe results per batch.

| Date | Host | Agents × interval × duration | Transport | Success | p50 | p95 | p99 | Notes |
|---|---|---|---|---|---|---|---|---|
| 2026-07-14 | Windows 10 dev (loopback) | 100 × 15 s × 3 m | HTTPS | 1200/1201 | 15.4 ms | 16.6 ms | 24.1 ms | 1 transient timeout; loadsim mem 16.5 MiB |
| 2026-07-14 | Windows 10 dev (loopback) | 100 × 15 s × 3 m | WSS | 1200/1200 | 1.0 ms | 1.6 ms | 13.8 ms | loadsim mem 16.6 MiB |
| 2026-07-16 | Windows 10 dev (loopback) | 100 × 10 s × 10 m | HTTPS | 6000/6000 | 15.0 ms | 18.7 ms | 45.3 ms | 5 probes/agent, 30 000 probe samples persisted; loadsim mem 17.1 MiB |
| 2026-07-16 | Windows 10 dev (loopback) | 100 × 10 s × 10 m | WSS | 6000/6000 | 1.2 ms | 2.1 ms | 33.5 ms | 5 probes/agent; one warm-up dial spike (max 1.3 s) then steady; loadsim mem 21.6 MiB |
| — | Linux VM (production-like) | 100 × 10 s × 10 m | HTTPS+WSS | _fill on release_ | | | | agent RSS < 30 MiB, CPU < 1% |

Both transports clear the p95 < 200 ms target with large margin at the full
100-agent fleet size (the v1 active-agent cap), now at the 10 s default sample
interval and with each agent reporting 5 TCP probe results per batch. The
probe-sample write path was confirmed end-to-end, not just measured for
latency: after each 10-minute run the database held exactly 6 000 metric
samples and 30 000 probe samples (100 agents × 5 targets × 60 batches), so the
ingest ownership guard persisted every fabricated sample rather than silently
dropping it. WSS ack latency is ~10× lower than HTTPS because it avoids
per-request connection setup; the lone WSS max spike (~1.3 s) is the first
dial/upgrade on a cold connection and clears immediately. A dev-host loopback
run is not a substitute for a real Linux VM measurement (fill the last row on
release), but it establishes the server is not the bottleneck at target scale.

The server binds plain HTTP on loopback (`127.0.0.1:8090` here); external TLS
is expected to terminate at a reverse proxy, so these loopback numbers reflect
the deployed topology's backend hop rather than a missing-TLS shortcut.

### Security regression checklist

Verified by unit/E2E suites on every run:

- Wrong, missing, or revoked agent credentials → 401 (`agent_revoked` for revoked).
- Expired / reused enrollment tokens → generic 401 (no enumeration).
- Cross-agent writes (auth identity ≠ batch `agent_id`) rejected.
- Oversized (>512 KiB) and trailing-value JSON rejected on every ingress.
- Admin state changes without CSRF → `403 csrf_invalid`; agent credentials
  never accepted on `/api/v1/*`.
- Login rate limited per direct peer; `X-Forwarded-*` never trusted.
- Webhook URLs stored AES-GCM-encrypted, masked in every API response;
  credentials/tokens/passwords never logged (logging redaction tests).


## Coverage goal

Gate releases on green `go test ./...`, `go vet ./...`, and a Linux cross-build in CI.
