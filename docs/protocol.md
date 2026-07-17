# Agent Protocol v1

The agent ingress surface is HTTPS and WSS, normally behind a user-managed TLS reverse proxy. The server does not terminate TLS. This release includes agent enrollment, Linux metric collection, **WSS-preferred metrics push with HTTPS fallback** and a bounded in-memory queue, `agent run`, **single-admin session authentication** (CLI init + `/api/v1/auth/*`), and management resource APIs. Remote command channel and alert delivery are not implemented yet.

Agent routes use the `/v1` prefix. Admin auth routes use `/api/v1/auth`. Agent connections are outbound only.

## Admin authentication (single admin)

Bootstrap (one-time, CLI only):

```bash
printf '%s' "$ADMIN_PASSWORD" | server init-admin --config PATH --password-stdin
```

HTTP:

- `GET /api/v1/auth/status` → `{"initialized":true|false}` (no auth).
- `POST /api/v1/auth/login` with `{"password":"..."}` (no username; fixed single admin). Success sets `sm_session` HttpOnly cookie and returns `csrf_token` + `expires_at`. Generic `401` on failure. Rate-limited by direct peer IP.
- `GET /api/v1/auth/session` with cookie → `authenticated` + `expires_at`; it does not rotate CSRF.
- `POST /api/v1/auth/logout` requires cookie + `X-CSRF-Token`; revokes the session.

Login returns the CSRF token in JSON and sets a readable `sm_csrf` Secure SameSite=Strict cookie; clients send the same value in `X-CSRF-Token`. The session cookie is HttpOnly. The database stores SHA-256 hashes only. Future `/api/v1/admin/*` accepts the session cookie only (never agent credentials) and enforces CSRF on state-changing methods. Default session TTL is 12 hours. Auth JSON bodies are capped at 64 KiB.

## Enrollment

`POST /v1/agent/enroll` accepts at most 512 KiB of strict JSON on the server. The agent client generates an Ed25519 key pair, posts the request, and accepts at most **64 KiB** of response body with a **10 s** default timeout:

```json
{
  "token": "one-time-bootstrap-token",
  "public_key": "base64-encoded-32-byte-Ed25519-public-key",
  "hostname": "host.example",
  "os": "linux",
  "arch": "amd64",
  "agent_version": "0.1.0"
}
```

The enrollment token, hostname, and 32-byte Ed25519 public key are required. Metadata strings are bounded and validated before storage. A successful request atomically consumes the one-time token and returns `201`:

```json
{
  "agent_id": "uuid",
  "credential": "32-byte-base64url-secret",
  "server_time": "2026-01-01T00:00:00Z"
}
```

The agent client requires a non-empty `agent_id`, a credential that decodes to 32 bytes (base64 raw URL / URL / standard), and a parseable `server_time`. On success it writes `identity.json` under the configured state directory (default `/var/lib/server-monitor`).

The raw token and credential are returned only to the caller and are never logged. Tokens and credentials are stored as salted Argon2id hashes on the server. Invalid, expired, or already-used tokens all return `401` with `error: "enrollment_token_invalid"`.

Enrollment uses an in-memory fixed-window limit of 10 attempts per minute per direct remote host. Proxy forwarding headers are deliberately not trusted.

CLI (agent):

```bash
agent enroll --server https://monitor.example.com --token-stdin [--state-dir PATH] [--force]
```

Production clients require HTTPS. Tests may inject a custom `http.Client` / allow HTTP only via an explicit test-only client option (not a production insecure flag).

## Metrics

`POST /v1/agent/metrics` accepts at most 512 KiB and requires exactly:

```text
Authorization: Agent <agent_id>:<credential>
```

A revoked, malformed, missing, or invalid credential returns `401`. The `agent_id` in a metric batch must exactly match the authenticated header identity; otherwise the server returns `403` with `error: "agent_identity_mismatch"`. Agent credentials authenticate only these agent ingress endpoints and do not provide future admin access.

Metric payloads use strict JSON (unknown fields rejected):

```json
{
  "protocol_version": 1,
  "agent_id": "uuid",
  "timestamp": "2026-01-01T00:00:00Z",
  "sequence": 42,
  "cpu": {"usage_percent": 12.5, "core_count": 4},
  "memory": {"total_bytes": 1, "used_bytes": 1, "available_bytes": 0, "usage_percent": 100},
  "load": {"load1": 0.1, "load5": 0.2, "load15": 0.3},
  "uptime_seconds": 100,
  "process_count": 10,
  "disks": [],
  "nics": [{
    "name": "eth0",
    "rx_bytes_total": 123456,
    "tx_bytes_total": 654321,
    "rx_bytes_per_second": 1024.5,
    "tx_bytes_per_second": 512.25,
    "rx_packets_total": 1000,
    "tx_packets_total": 900,
    "rx_packets_per_second": 10.5,
    "tx_packets_per_second": 9.5,
    "rx_errors_total": 0,
    "tx_errors_total": 1
  }],
  "traffic": {
    "cycle_key": "2026-01-01@UTC", "reset_day": 1, "timezone": "UTC",
    "rx_bytes": 1234, "tx_bytes": 5678,
    "nics": [{"name":"eth0","rx_bytes":1234,"tx_bytes":5678}]
  }
}
```

`traffic` is optional for compatibility with collectors that have not enabled persisted accounting. Its cycle key is the local cycle start date plus IANA zone (`YYYY-MM-DD@Area/Location`). First observation and cycle transitions establish a baseline with zero usage. Increasing cumulative counters add deltas; rollback adds no delta but preserves already accrued usage. State is atomically persisted in `traffic.json`. `lo` is excluded; configured CSV names may also be excluded. Physical and virtual interfaces can overlap and are not deduplicated automatically.

`protocol_version` is currently exactly `1`. Timestamp and agent ID are required. Floating-point metric fields must be finite and nonnegative; percentage fields (`cpu.usage_percent`, `memory.usage_percent`, `disks[].usage_percent`) must be in **0–100**. `cpu.core_count` is a nonnegative integer logical core count (0 when unknown). At most 128 disks and 128 NICs are accepted. Historic samples are idempotent by `(agent_id, timestamp)`. `metric_latest` updates only when the incoming timestamp is at least the existing latest timestamp, so late arrivals cannot regress it. Metrics use an in-memory fixed-window limit of 120 submissions per minute per authenticated agent.

Responses are `202 {"status":"accepted"}`, including duplicate samples. Malformed JSON and validation errors return structured `400` JSON; over-limit bodies return `413`.

## Versioning

Protocol versions are carried in the body. Breaking payload changes require a new protocol version. Timestamps are RFC3339 UTC. `sequence` is retained for agent-side ordering/diagnostics; v1 idempotency is timestamp-based.

## Metric collection (agent)

Linux agents assemble `MetricBatch` in `internal/agent/collect` without shelling out:

| Field | Source |
|-------|--------|
| `cpu.usage_percent` / `core_count` | Delta of aggregate `/proc/stat` `cpu` line, summing only `user` through `steal` (guest fields are already included in user/nice); idle+iowait treated as idle. Core count from `cpuN` lines. First sample and counter rollback yield 0% and reset the baseline. |
| `memory.*` | `/proc/meminfo` (`MemAvailable` preferred; fallback `MemFree+Buffers+Cached`). `used = total - available`. |
| `load.*` | `/proc/loadavg` |
| `uptime_seconds` | `/proc/uptime` (integer seconds) |
| `process_count` | Count of numeric directories under `/proc` |
| `disks[]` | `/proc/mounts` (octal field unescape) + `statfs`; capacity uses `f_frsize` when nonzero (fallback `f_bsize`) with checked arithmetic. `total_bytes=blocks×size`, `used_bytes=(blocks-bfree)×size`, `free_bytes=bavail×size`; usage is `used/(used+free)` to reflect capacity available to non-root writers. Exclude pseudo types (`proc`, `sysfs`, `tmpfs`, `devtmpfs`, `cgroup`/`cgroup2`, …). **overlay is retained**. Deduplicate, sort, cap at 128. Per-mount errors do not abort the batch. |
| `nics[]` | `/sys/class/net/*/statistics/{rx,tx}_{bytes,packets,errors}`. Byte totals/rates are required; packet/error fields are optional and omitted (`omitempty`) when that sysfs field fails. Every read/parse failure is returned in collection errors. Per-field validity and timestamps ensure a failed optional field neither emits a false zero nor updates/poisons its baseline; unrelated valid rates continue. First sample / that counter’s rollback ⇒ its rate 0 while its current total remains. `rx_bytes` and `tx_bytes` failures omit the whole NIC. Loopback omitted by default. Cap 128, sorted names; invalid/traversal names rejected. |

Partial collection returns `(MetricBatch, []error)` so one failed mount/NIC/field does not drop the whole sample. Runtime collection on non-Linux with the production OS filesystem returns `ErrUnsupportedPlatform`; tests inject fixture roots.

## HTTPS metrics transport (agent)

`internal/agent/transport` POSTs validated batches to `/v1/agent/metrics`:

| Concern | Behavior |
|---------|----------|
| URL | HTTPS only in production; constructed from identity `server_url` + `/v1/agent/metrics` |
| Auth | Exact `Authorization: Agent <agent_id>:<credential>` |
| Headers | `Content-Type: application/json`, `User-Agent: server-monitor-agent/<version>` |
| Timeout | Overall client timeout ≤ **10s** |
| Response | Max **64 KiB**; `202` success; `401` → unauthorized/revoked sentinel (stop run with exit 78); `400` → permanent drop; `429`/5xx/network → retryable |
| Queue | Memory-only, capacity **2 including in-flight/retry head**; full enqueue evicts oldest so latest two remain; stable entry identity prevents an evicted in-flight completion from removing newer data; single worker preserves chronological delivery among retained entries |
| Shutdown | Stop collection/enqueue; drain retained sends for up to **10s** without retry-backoff delay; each retryable retained entry is attempted at most once during drain; then force-cancel and return promptly even if a custom sender ignores context. Unauthorized closes immediately. |
| Retry | Exponential backoff with jitter, min ~1s, max 5m; context cancel stops immediately |
| Persistence | No on-disk metric spool in v1; traffic accounting still uses `traffic.json` |
| Secrets | Errors and logs never include credential or request body material |

`agent run` wires config → secure identity load → traffic accountant → collector (sequence starts at 1) → queue → **WSS-preferred client** (HTTPS fallback). SIGINT/SIGTERM shut down gracefully.

## WSS metrics stream

`GET /v1/agent/stream` upgrades to a WebSocket after the same device authentication used by HTTPS metrics:

```text
Authorization: Agent <agent_id>:<credential>
```

Failed authentication returns a normal HTTP `401` **before** upgrade (revoked agents included). After upgrade:

| Concern | Behavior |
|---------|----------|
| Ingest | Each client text/binary message is one strict JSON `MetricBatch` (unknown fields rejected; max **512 KiB** per message) |
| Validation / storage | Same `ingest.Service` path as `POST /v1/agent/metrics` (identity match, future-skew, SQLite write, rate limit **120/min per agent**) |
| Success ack | Server → agent `{"status":"accepted"}` |
| Errors | Server → agent `{"error":"...","message":"..."}` (no credentials); session stays open for validation/rate-limit errors |
| Ping / pong | Server emits WebSocket **ping** every **30 s**; client also may ping. Read idle ~**90 s** reaps silent peers. A client MUST keep a read in flight continuously (not only after writing a batch): most WebSocket libraries answer pings only while reading, so a write-only client is dropped after ~90 s |
| Session limits | At most one active stream per authenticated agent and **4096** streams process-wide; excess upgrades are rejected before WebSocket resources are allocated |
| Backpressure | At most two unread application messages are queued per stream; excess closes the stream with retry-later semantics so control-frame processing cannot block |
| Server → agent app messages | **Only** non-executable `config_hint`: `{"type":"config_hint","sample_interval_seconds":10,"revision":1,"probe_targets":[{"id":"uuid","address":"host:port"}]}`. **No** commands, shell, exec, or file channel |
| Compression | Disabled |
| Origin | Non-browser device clients; origin verification is not applied to Agent-auth upgrades |

### Agent WSS client

`internal/agent/transport.WSSClient` implements the same `Sender` interface as HTTPS:

| Concern | Behavior |
|---------|----------|
| Preference | Dial `wss://…/v1/agent/stream` (from identity HTTPS `server_url`) first |
| Auth | Exact `Authorization: Agent <agent_id>:<credential>` on the handshake |
| Fallback | After **3 consecutive WSS connection/session failures**, switch to existing HTTPS `POST /v1/agent/metrics` for delivery |
| Recovery | While on HTTPS fallback, each send **probes** WSS once; success re-prefers WSS automatically |
| Permanent / 401 | Valid application responses prove stream health and reset WSS failure count. Payload validation/body-too-large responses are permanent batch drops; handshake `401` stops the run (exit 78), while other handshake 4xx count as WSS unavailability and fall back |
| Queue | Unchanged: memory-only, capacity **2** newest batches |
| Secrets | Errors and logs never include credential or body material |

Production requires `wss` (derived from HTTPS base URL). Tests may allow `ws` only via an explicit insecure test option.


