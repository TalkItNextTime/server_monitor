# Configuration

See also: [architecture](architecture.md), [protocol](protocol.md), [security](security.md), [operations](operations.md).

## Loading and precedence

The config loader uses this order, with the highest-precedence non-empty setting winning:

1. CLI flags
2. `SM_*` environment variables
3. YAML configuration file
4. Built-in defaults

The server requires an explicit config path: `server serve --config PATH`. This deliberately avoids selecting a host-specific default path on Windows development machines while preserving `/etc/server-monitor/server.yaml` as the conventional Linux deployment location. For example:

```bash
server serve --config /etc/server-monitor/server.yaml
```

The parser is intentionally **not** a general YAML implementation. It supports only a flat document containing `key: value` scalar pairs, blank lines, and `#` comments. Values may use single or double quotes. Nested maps, lists, anchors, tags, flow collections, and multi-document files are rejected. See [deploy/examples/server.yaml](../deploy/examples/server.yaml) and [deploy/examples/agent.yaml](../deploy/examples/agent.yaml).

## Server

| YAML key | Environment | CLI flag | Default | Description |
|---------|-------------|----------|---------|-------------|
| `listen_addr` | `SM_LISTEN_ADDR` | `--listen` | `127.0.0.1:8080` | HTTP listen address, normally loopback behind a TLS reverse proxy. |
| `db_path` | `SM_DB_PATH` | `--database` | `/var/lib/server-monitor/server.db` | SQLite database path; WAL is enabled on open. |
| `master_key` | `SM_MASTER_KEY` | `--master-key` | *(empty)* | Optional standard-base64 value decoding to exactly 32 bytes. Never print or log it. |
| `public_url` | `SM_PUBLIC_URL` | `--public-url` | *(empty)* | Optional external agent URL; must be an HTTPS URL. |

`master_key` is a secret. Put it in a protected environment variable or a permission-restricted config file, never in source control. The server logs only whether it was supplied, never its value.

### SQLite WAL

On startup the server runs `PRAGMA journal_mode=WAL`, `PRAGMA foreign_keys=ON`, `PRAGMA busy_timeout=5000`, and `PRAGMA synchronous=NORMAL`. Back up with SQLite backup API or copy after a checkpoint.

## Server admin bootstrap

The single admin password is **not** a configuration key. Initialize once:

```bash
printf '%s' "$ADMIN_PASSWORD" | server init-admin --config /etc/server-monitor/server.yaml --password-stdin
```

`--password-stdin` is required. Passwords are never accepted from argv or YAML. Minimum length 12, maximum 1024 bytes. See [security](security.md) and [operations](operations.md).

## Agent

| YAML key | Environment | CLI flag | Default | Description |
|---------|-------------|----------|---------|-------------|
| `server_url` | `SM_SERVER_URL` | `enroll --server` | *(empty)* | External HTTPS server base URL. Empty is permitted before enrollment. |
| `sample_interval` | `SM_SAMPLE_INTERVAL` | `run --sample-interval` | `10s` | Go duration (`15s`) or bare seconds (`15`); must be 10–60 seconds. |
| `state_dir` | `SM_STATE_DIR` | `enroll/run --state-dir` | `/var/lib/server-monitor` | Local runtime state path (`identity.json`, `traffic.json`). Memory-only metric queue (max 2 batches) is not persisted. |
| `traffic_reset_day` | `SM_TRAFFIC_RESET_DAY` | *(none)* | `1` | Cycle reset local calendar day, 1–28. |
| `traffic_timezone` | `SM_TRAFFIC_TIMEZONE` | *(none)* | `UTC` | IANA timezone used for cycle boundaries. The binary embeds Go `tzdata`. |
| `traffic_exclude_names` | `SM_TRAFFIC_EXCLUDE_NAMES` | *(none)* | *(empty)* | CSV interface names excluded in addition to `lo`. |

The agent accepts only HTTPS `server_url` values. Configure the external reverse-proxy URL, not the server's internal loopback address.

### Enrollment token (not stored in config)

Enrollment tokens are **never** read from or written to YAML. Supply them only via:

| Source | Flag / env | Notes |
|--------|------------|-------|
| CLI | `enroll --token TOKEN` | Avoid putting tokens in shell history when possible. |
| Stdin | `enroll --token-stdin` | Preferred; mutually exclusive with `--token`. |
| Environment | `SM_ENROLLMENT_TOKEN` | Useful for automation; not persisted by the agent. |

```bash
# Preferred: token not in argv
printf '%s' "$TOKEN" | agent enroll --server https://monitor.example.com --token-stdin --state-dir /var/lib/server-monitor

# Or env
SM_ENROLLMENT_TOKEN=... agent enroll --server https://monitor.example.com
```

Successful enrollment writes `state_dir/identity.json` (mode `0600` on Linux) containing `agent_id`, credential, Ed25519 keys, server URL, and enrollment timestamp. The credential and private key are never printed. Re-enrollment requires `--force` and replaces identity only after a successful remote enroll.

### Agent run

```bash
agent run --config /etc/server-monitor/agent.yaml
# or with overrides
agent run --state-dir /var/lib/server-monitor --sample-interval 15s
```

`agent run` loads identity from `state_dir`, collects metrics at `sample_interval` (first sample immediately), and sends each retained batch over the authenticated WSS stream at `GET /v1/agent/stream` when available. After **three consecutive WSS connection/session failures**, it delivers through the existing HTTPS `POST /v1/agent/metrics` endpoint. While using HTTPS fallback, each send probes WSS once; a successful stream send automatically restores WSS preference. Healthy-stream application responses such as rate limiting or temporary ingest errors are retried by the queue and do **not** count as WSS connection failures. Production run is **Linux only**; non-Linux hosts return a clear unsupported error.

`identity.server_url` is authoritative for transport. If YAML/env/CLI set `server_url`, it must match the enrolled URL exactly (prevents accidental credential use against a different endpoint). When config `server_url` is empty, the identity URL is used.

Metric delivery uses a **memory-only** queue with capacity **two including the current in-flight/retry batch**. When full, the oldest retained batch is evicted so the latest two remain; collection is non-blocking relative to slow transport. There is **no on-disk metric spool** in v1; traffic accounting still persists to `traffic.json`. On shutdown, the agent stops accepting/collecting and attempts a bounded **10s drain** without waiting through long retry backoff, then returns at the deadline even if an injected sender ignores cancellation. A `401` (revoked/unauthorized) stops immediately with exit status **78**; the supplied systemd unit prevents restart for that status so re-enrollment is explicit.

Optional `--config PATH` applies the usual precedence for `server_url` / `state_dir` / `sample_interval`.

## Public status page and site theming

The public status page is **disabled by default** and is controlled entirely
through the authenticated admin API (`PUT /api/v1/admin/site-settings`), not
through YAML — these are runtime settings stored in the `site_settings` row,
not process configuration. See [operations](operations.md) for the enable
procedure and [security](security.md) for the projection whitelist.

| Setting | Values | Default | Notes |
|---------|--------|---------|-------|
| `public_page_enabled` | bool | `false` | Master switch. While off, `/public/v1/*` responds `404` with a body identical to an unknown node so its existence is not observable. |
| `theme_color` | preset enum | preset default | Site accent color; status colors do **not** follow it. |
| `panel_style` | `frosted` / `solid` | `frosted` | Panel texture; per-visitor light/dark is separate and client-side. |
| `bg_type` | `none` / preset / `image` | `none` | Background style. `none` clears any stored `bg_url`. |
| `bg_url` | https URL | *(empty)* | Background image; **must be https** and is rejected otherwise. Only meaningful when a background is set. |
| `default_card_style` | `ring` / `compact` | `ring` | Default node-card variant on the public page; a visitor can toggle A/C locally. |

Per-node public settings live on the node, not in site settings, and are edited
from the agent detail page (`PUT /api/v1/admin/agents/{id}/profile`): `alias`,
`region_code`, `public_enabled` (per-node opt-in, independent of the master
switch), `traffic_limit_bytes` + `traffic_meter` (progress bar), and
`sort_weight`. A node's stable, non-reversible `public_id`
(`base32(HMAC-SHA256(secret, agent_id))`, 12 chars) is derived server-side; the
real `agent_id`, hostname, and address are never projected to the public API.

TCP probe targets are configured per node (`POST /api/v1/admin/agents/{id}/probe-targets`),
at most **5** per node. The server advises the agent of enabled targets via the
non-executable `config_hint` (see [protocol](protocol.md)); the agent performs
outbound TCP-connect latency probes only — no ICMP, and the server never
initiates connections.

## Reverse proxy

Terminate TLS at a user-operated reverse proxy and point agents at its external HTTPS URL. The agent derives the WSS URL from that same HTTPS base URL (`https://host/base` → `wss://host/base/v1/agent/stream`). The proxy must support long-lived WebSocket upgrades for `/v1/agent/stream` and ordinary HTTPS requests for enrollment and `/v1/agent/metrics` fallback.

Forward the original host/protocol as appropriate for your proxy, and preserve the WebSocket handshake headers:

- `X-Forwarded-Proto: https`
- `Upgrade: websocket`
- `Connection: upgrade`
- the original `Authorization: Agent …` header

Recommended proxy behavior:

- Use an idle timeout longer than the protocol heartbeat/read-idle window (at least **120 seconds**; server and agent exchange WebSocket pings every **30 seconds**).
- Do not buffer WebSocket traffic.
- Do not redirect agent endpoints to another origin; clients reject redirects to avoid forwarding credentials.
- Keep `POST /v1/agent/metrics` reachable so HTTPS fallback remains available.
- Apply source-aware rate limiting at the TLS proxy if desired; the application uses the direct peer and deliberately does not trust `X-Forwarded-For` for security decisions.

No agent-side TLS certificate or inbound agent listener is required.
