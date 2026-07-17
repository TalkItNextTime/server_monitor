# server-monitor

Lightweight Linux server monitoring: a **server** binary (control plane + API + embedded operator UI) and an **agent** binary (metrics collector). Agents connect **outbound** to the server through your reverse proxy (HTTPS/WSS); no inbound listeners on agents.


## v1 scope (confirmed)

| Area | Constraint |
|------|------------|
| Platform | **Linux only** (agent + server deployment target) |
| Scale | **≤ 100 agents** per server instance |
| Connectivity | **Outbound HTTPS/WSS** from agent → user reverse proxy → server |
| Security | **No** agent listeners, **no** remote shell/commands, **no** RBAC (single admin planned) |
| Credentials | **Per-device** enrollment and credential lifecycle |
| History | **7 days** of retained samples |
| Sampling | **15 s** default interval |
| Storage | **SQLite** with **WAL** mode |
| Traffic | **Monthly** usage/budget settings (see [configuration](docs/configuration.md)) |
| Alerts | **Markdown** webhook targets: generic, Feishu, DingTalk, Discord, Slack ([alerts](docs/alerts.md)) |

## Quick start

```bash
go test ./...
make build
./bin/server --version
./bin/agent --version

# Copy and edit the deliberately flat YAML example first.
./bin/server serve --config deploy/examples/server.yaml

# Enroll an agent (token from admin/bootstrap; never store token in YAML).
printf '%s' "$ENROLLMENT_TOKEN" | ./bin/agent enroll \
  --server https://monitor.example.com \
  --token-stdin \
  --state-dir /var/lib/server-monitor

# Run the collector (Linux production; requires prior enroll).
./bin/agent run --config deploy/examples/agent.yaml
```

`server serve` opens and migrates SQLite, then serves local health/readiness, agent enroll/metrics ingress (HTTPS and WSS), admin session/API routes, and the embedded operator SPA at `/`. `agent enroll` writes a local identity under `state_dir`; `agent run` sends metrics over **WSS when available**, falls back to the existing HTTPS metrics endpoint after three consecutive WSS connection/session failures, and automatically re-prefers WSS after recovery. Delivery uses a memory-only 2-batch queue (capacity includes in-flight; bounded 10s shutdown drain). See [Configuration](docs/configuration.md) for the `CLI > SM_* environment > YAML > defaults` precedence and supported YAML subset.

### Operator UI (web/)

```bash
cd web
npm install
npm run dev          # Vite on :5173, proxies /api to :8080
npm test
npm run typecheck
npm run build        # vite → web/dist → internal/webui/dist (go:embed)
```

After `npm run build`, `make build` embeds the dashboard into the server binary. First-time admin remains CLI-only: `server init-admin --config ... --password-stdin`.

## Documentation

- [Architecture](docs/architecture.md) — components, data flow, deployment
- [Protocol](docs/protocol.md) — enrollment, HTTPS fallback, and WSS metrics stream
- [Security](docs/security.md) — threat model, credentials, TLS
- [Configuration](docs/configuration.md) — server and agent settings
- [Operations](docs/operations.md) — runbooks, backup, upgrades
- [Alerts](docs/alerts.md) — webhook formats and routing
- [Testing](docs/testing.md) — local and CI expectations
- [HTTP API](docs/api/openapi.yaml) — OpenAPI 3 (admin API, planned)

## Build

```bash
cd web && npm install && npm run build && cd ..
make test
make build          # host OS binaries in bin/ (embeds UI)
make build-linux    # linux/amd64 artifacts
```

Inject release metadata:

```bash
make build VERSION=1.0.0 COMMIT=$(git rev-parse --short HEAD) DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ)
```

## License

TBD.
