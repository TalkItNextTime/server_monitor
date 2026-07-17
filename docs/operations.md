# Operations

See also: [configuration](configuration.md), [security](security.md), [testing](testing.md), [architecture](architecture.md).

## Deployment topology

1. Run **server** on a Linux VM or container with a persistent volume for `db_path`.
2. Place a **reverse proxy** (nginx, Caddy, Traefik) in front to terminate TLS.
3. Initialize the **single admin** with `server init-admin` (password via stdin).
4. Enroll **agents** with `agent enroll`, then run `agent run` (or enable the systemd unit).
5. Create enrollment tokens and manage agents via authenticated admin REST APIs (`/api/v1/admin/*`); restrict agent ingress and admin paths at the proxy as appropriate.

## Running the server

Build Linux artifacts on a development host, then install/copy them to the Linux server:

```bash
make build-linux
install -m 0755 bin/server-linux-amd64 /usr/local/bin/server
install -d -m 0750 /etc/server-monitor /var/lib/server-monitor
install -m 0600 deploy/examples/server.yaml /etc/server-monitor/server.yaml

# Set secrets through the service manager or a protected environment file, not shell history.
export SM_MASTER_KEY='base64-encoded-32-byte-key'
export SM_PUBLIC_URL='https://monitor.example.com'
/usr/local/bin/server serve --config /etc/server-monitor/server.yaml
```

`--config` is required. This makes Windows development behavior predictable while `/etc/server-monitor/server.yaml` remains the documented Linux production convention. Override individual settings only when necessary:

```bash
/usr/local/bin/server serve --config /etc/server-monitor/server.yaml \
  --listen 127.0.0.1:8080 --database /var/lib/server-monitor/server.db
```

The server opens SQLite, applies transactional migrations, then exposes:

- `GET /healthz` → `200 {"status":"ok"}` while the process is alive.
- `GET /readyz` → `200 {"status":"ready"}` only after the database has opened and migrated; otherwise `503` JSON with `status: unavailable`.
- `POST /v1/agent/enroll` → one-time enrollment token consumption and per-agent credential issuance.
- `POST /v1/agent/metrics` → authenticated version-1 metric ingestion. Samples more than 5 minutes ahead of server UTC are rejected with `timestamp_out_of_range`, preventing future timestamps from poisoning latest/online state.
- `GET /api/v1/auth/status`, `POST /api/v1/auth/login`, `GET /api/v1/auth/session`, `POST /api/v1/auth/logout` → single-admin session auth.
- `GET /api/v1/admin/agents`, `GET /api/v1/admin/agents/{id}`, `GET /api/v1/admin/agents/{id}/metrics` → agent overview and bounded history (session cookie; agent credentials never accepted). History streams the complete indexed requested range and retains only the last valid sample per bucket, so dense ranges are not prefix-truncated and payload memory stays bounded by ≤10k buckets.
- `POST /api/v1/admin/enrollment-tokens`, `POST|DELETE /api/v1/admin/agents/{id}/revoke` → sensitive writes require CSRF double-submit; session is re-checked in the store transaction before commit.
- Metric sample retention runs at startup and hourly: deletes `metric_samples` strictly older than UTC now−7d in batches of ≤10k; `metric_latest` is never touched.
- Embedded operator UI (SPA) at `/` from `internal/webui` (`go:embed` of `dist/*`). Hashed assets under `/assets/*` are served with long-cache immutable headers; `index.html` is `Cache-Control: no-cache`. SPA client routes fall back to `index.html`. Paths under `/api/*`, `/v1/*`, `/healthz`, and `/readyz` are never rewritten to the SPA (API 404s stay JSON).

### Operator UI

Build and embed the React dashboard before shipping a server binary:

```bash
cd web
npm install
npm run build    # vite build + copy to internal/webui/dist
cd ..
make build       # embeds dist via go:embed
```

Local UI development (API on :8080, Vite proxy on :5173):

```bash
# terminal 1
./bin/server serve --config deploy/examples/server.yaml
# terminal 2
cd web && npm run dev
```

Open `http://127.0.0.1:5173`. Production serves the same UI from the server binary after `npm run build`. Admin init remains CLI-only (`server init-admin --password-stdin`); the login page explains this when `initialized=false`. Alerts UI is not implemented yet.

```bash
# Prefer stdin so the password is not stored in shell history.
printf '%s' "$ADMIN_PASSWORD" | /usr/local/bin/server init-admin   --config /etc/server-monitor/server.yaml   --password-stdin
```

On success the process prints only `admin initialized`. Minimum password length is 12. A second run refuses with `admin already initialized` and does not replace the password. Enrollment tokens are created via `POST /api/v1/admin/enrollment-tokens` (raw token returned once; audit records TTL only). Put ingress behind the external TLS proxy; raw enrollment tokens, credentials, and admin passwords must never be placed in logs. Production session cookies are **Secure**; TLS is expected at the proxy. Configure the reverse proxy with its own distributed/source-aware login rate limit; the application limiter deliberately keys the direct peer and does not trust forwarded headers.

Send `SIGINT` or `SIGTERM` for graceful HTTP shutdown and database close. The server does not terminate TLS itself; the external reverse proxy does.

## Agent enrollment

Install the Linux agent binary, create the state directory, and enroll against the public HTTPS URL:

```bash
install -m 0755 bin/agent-linux-amd64 /usr/local/bin/agent
install -d -m 0700 /var/lib/server-monitor

# Prefer --token-stdin so the token is not stored in shell history.
printf '%s' "$ENROLLMENT_TOKEN" | /usr/local/bin/agent enroll \
  --server https://monitor.example.com \
  --token-stdin \
  --state-dir /var/lib/server-monitor
```

On success the agent prints only:

```text
agent_id=<uuid>
state_path=/var/lib/server-monitor/identity.json
```

Identity is written atomically under `state_dir` with directory mode `0700` and file mode `0600` on Linux. The long-lived credential and Ed25519 private key are stored in that file and must never be logged or committed.

If `identity.json` already exists, enrollment fails unless `--force` is set. `--force` contacts the server first and replaces the local identity only after a successful response.

Token sources (never from YAML): `--token`, `--token-stdin` (mutually exclusive), or `SM_ENROLLMENT_TOKEN`.

## Agent collector (`agent run`)

After enrollment, start the collector against the same HTTPS URL stored in identity:

```bash
install -m 0600 deploy/examples/agent.yaml /etc/server-monitor/agent.yaml
# edit server_url / sample_interval / traffic_* as needed; server_url must match identity if set
/usr/local/bin/agent run --config /etc/server-monitor/agent.yaml
```

Behavior:

- First sample is taken immediately, then every `sample_interval` (10–60s).
- Sequence numbers start at **1** per process; first CPU/NIC rates are zero by design.
- HTTPS POST to `/v1/agent/metrics` with `Authorization: Agent <id>:<credential>`, `User-Agent: server-monitor-agent/<version>`, JSON body, 10s request timeout, 64 KiB response limit.
- In-memory queue capacity is exactly **two batches including an in-flight/retry batch**. When full, the oldest retained batch is evicted so the latest two remain. No on-disk metric spool in v1. Collection continues while the send worker retries with exponential backoff + jitter (~1s–5m).
- On SIGINT/SIGTERM the agent stops collecting/accepting new batches and performs a bounded **10s drain** of retained sends without waiting through retry backoff; after the deadline, in-flight work is canceled.
- Permanent `400` drops that batch and continues; `401` (revoked/unauthorized) exits with status **78** and a safe message (re-enroll required). The systemd unit uses `RestartPreventExitStatus=78` so revoked credentials do not cause an infinite restart loop.
- Linux production only; Windows/macOS `run` returns a clear unsupported error.
- State files under `state_dir` (`identity.json`, `traffic.json`) remain mode `0600` / dir `0700` on Linux.

### systemd

A unit template is provided at [deploy/systemd/server-monitor-agent.service](../deploy/systemd/server-monitor-agent.service):

```bash
# Create system user (once)
useradd --system --home /var/lib/server-monitor --shell /usr/sbin/nologin server-monitor-agent
install -d -o server-monitor-agent -g server-monitor-agent -m 0700 /var/lib/server-monitor
install -d -m 0755 /etc/server-monitor
install -m 0600 deploy/examples/agent.yaml /etc/server-monitor/agent.yaml
install -m 0755 bin/agent-linux-amd64 /usr/local/bin/agent

# Enroll as the service user (or root, then chown state)
sudo -u server-monitor-agent /usr/local/bin/agent enroll \
  --server https://monitor.example.com --token-stdin --state-dir /var/lib/server-monitor

install -m 0644 deploy/systemd/server-monitor-agent.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now server-monitor-agent.service
systemctl status server-monitor-agent.service
```

The unit uses `User=server-monitor-agent`, `StateDirectory=server-monitor`, `StateDirectoryMode=0700`, `ProtectSystem=strict`, `NoNewPrivileges`, `PrivateTmp`, `ProtectHome`, `RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6`, empty capability set (outbound-only), `Restart=on-failure`, and `RestartPreventExitStatus=78`. Exit 78 is the terminal revoked/unauthorized state and requires operator re-enrollment rather than automatic restart. `ExecStart` runs `agent run --config /etc/server-monitor/agent.yaml`. Install the example agent config mode `0600`; identity and traffic state remain private under the systemd-managed state directory.

## Backup and restore

1. **Graceful**: send `SIGTERM` to server; wait for connections to drain.
2. **Checkpoint**: `sqlite3 server.db "PRAGMA wal_checkpoint(TRUNCATE);"` or use online backup.
3. Copy `server.db` (plus `-wal`/`-shm` only if not checkpointed) to backup storage.
4. Restore: stop server, replace file, start server; later agents reconnect automatically.

Avoid NFS for a live SQLite database. Back up each agent's `state_dir/identity.json` offline with root-only permissions if hosts are re-imaged.

## Upgrades

1. Build new binaries with [Makefile](../Makefile) version ldflags.
2. Replace the server binary; schema migrations run transactionally at server startup.
3. Replace agents in batches; re-run `enroll --force` only when credentials must be reissued.
4. Check `GET /readyz` through the local listener after every restart.

## Capacity (≤100 agents)

At a **15 s** interval and modest payload size, expect low CPU on the server; monitor SQLite file growth. Retention deletes samples older than **7 days** at startup and hourly (batch ≤10k rows per transaction), which bounds history table size; `metric_latest` is retained. If approaching the agent cap, plan a second server only after a multi-instance design.

## Observability

- Server logs structured JSON to stderr. Secret fields such as master keys, credentials, and tokens are redacted.
- Agent enrollment never prints credentials or private keys; push failures must not log credential values either.
- Admin init/login never prints passwords, session tokens, or Argon2 hashes. Audit rows store actions and bounded peer IP only.

## Incident checklist

| Symptom | Action |
|---------|--------|
| Server not ready | Check database path permissions and logs; call local `/readyz`. |
| All agents offline | Check proxy TLS, `public_url`, and server process. |
| Enrollment fails with already enrolled | Use `--force` only after confirming a new token and intentional re-issue. |
| Admin login fails after reinstall | Re-run `init-admin` only on a fresh database; existing DBs refuse re-init. |
| CSRF / 403 on admin actions | Read the `sm_csrf` cookie and send the identical value in `X-CSRF-Token`; if missing, log in again. |
| Identity permission errors on Linux | Ensure `identity.json` is a regular file mode `0600` and not group/world accessible. |
| DB locked errors | Verify WAL; avoid NFS for live DB. |
| Webhook spam | Tune alert rules; check [alerts](alerts.md) dedupe. |
