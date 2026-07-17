# Architecture

See also: [README](../README.md), [protocol](protocol.md), [security](security.md), [configuration](configuration.md), [operations](operations.md).

## Overview

```
                    [ Reverse proxy: TLS termination ]
                              |
                    HTTPS / WSS (public)
                              |
                      +-------v-------+
                      |    server     |
                      |  API + store  |
                      |  SQLite WAL   |
                      +-------^-------+
                              |
              outbound only   |   (≤100 agents)
         +--------------------+--------------------+
         |                    |                    |
    +----+----+          +----+----+          +----+----+
    |  agent  |          |  agent  |          |  agent  |
    | (Linux) |          | (Linux) |          | (Linux) |
    +---------+          +---------+          +---------+
```

- **Server**: single process; admin HTTP API; agent ingress (HTTPS and/or WSS); persistence; alert evaluation; retention (7 days).
- **Agent**: single process; local metrics collection; periodic push (default **15 s**); no listening ports for control or data plane.

## Design goals (v1)

1. **Small blast radius**: agents never accept remote commands or open service ports for the monitor.
2. **Simple ops**: one SQLite file, WAL for concurrent readers/writers, backup-friendly.
3. **Bounded scale**: tuned for **≤100 agents** (connection count, DB size, alert fan-out).
4. **Proxy-friendly**: all agent traffic is **outbound** to a URL you configure (works behind NAT and corporate egress).

## Major components (planned layout)

| Package / binary | Responsibility |
|------------------|----------------|
| `cmd/server` | CLI: `serve`, `init-admin`, `--version` |
| `cmd/agent` | CLI: `enroll`, `run`, `--version` |
| `internal/buildinfo` | Link-time version metadata |
| `internal/agent/collect` | Linux metrics sampling into `MetricBatch` |
| `internal/agent/traffic` | Current-cycle NIC usage accounting (`traffic.json`) |
| `internal/agent/transport` | WSS-preferred metrics client + HTTPS fallback + bounded memory queue |
| `internal/agent/identity` | Secure identity load/save |
| `internal/server/ingest` | Authenticated metric intake (HTTPS) |
| `internal/server/stream` | Authenticated agent WSS stream (`GET /v1/agent/stream`) |
| `internal/server/enroll` | One-time enrollment |
| `internal/server/adminauth` | Single-admin password login, sessions, CSRF middleware |
| `internal/server/adminapi` | Admin REST: agents, history, enrollment tokens, revoke |
| `internal/server/retention` | Hourly + startup metric_samples cleanup (7d) |
| `internal/server/auth` | Argon2id hashing, agent + password verify, token helpers |
| `internal/server/store` | SQLite schema and persistence |
| `internal/webui` | Embedded operator SPA (`go:embed dist/*`); SPA fallback; hashed asset cache |
| `web/` | React operator dashboard (Vite, TanStack Query, uPlot) |
| *(future)* alerter | Rule engine → Markdown webhooks |

## Data lifecycle

1. Agent samples host metrics every **15 s** (configurable within documented bounds).
2. Agent POSTs (or streams) normalized samples to server with **per-device** credentials.
3. Server writes time-series rows; a startup + hourly retention job drops `metric_samples` strictly older than **7 days** (batches ≤10k); `metric_latest` is kept.
4. Alert rules evaluate on ingest or on schedule; notifications go to configured webhook targets ([alerts](alerts.md)).

## Traffic accounting

Monthly counters (per agent and/or global) support budget settings documented in [configuration](configuration.md). Enforcement is **soft** (warn/alert) unless extended in a later release.

## Non-goals (v1)

- Windows/macOS agents, Kubernetes operator, multi-tenant RBAC, remote execution, agent-side HTTP servers.

## API surface

Admin auth endpoints and admin REST API are specified in [openapi.yaml](api/openapi.yaml). The operator SPA is served from `/` by `internal/webui` after API routes. Agent protocol details are in [protocol.md](protocol.md). Agent credentials never grant admin access.