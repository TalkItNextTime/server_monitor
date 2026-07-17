# Security

See also: [protocol](protocol.md), [configuration](configuration.md), [operations](operations.md).

## Threat model (v1)

**Assets**: metric data, device credentials, admin API access, webhook URLs (often contain secrets).

**Assumptions**:

- Server runs behind a **user-operated reverse proxy** with TLS.
- Agents run on **Linux** servers you control.
- Attacker may attempt credential theft from agents, replay of metric POSTs, or admin API abuse.

**Out of scope v1**: formal RBAC, HSM, SIEM integration, compliance certifications.

## Core controls

| Control | Implementation intent |
|---------|------------------------|
| No inbound agent services | Agent has **no** listener for monitor control/data |
| No remote commands | Protocol has **no** exec/shell/file channel |
| Outbound-only agents | Firewall allows egress HTTPS/WSS only |
| Per-device credentials | Compromise of one agent does not rotate others automatically; admin can revoke per `device_id` |
| TLS | All production traffic over HTTPS/WSS; pin proxy cert optional via agent config |
| SQLite at rest | OS filesystem permissions; optional full-disk encryption (operator responsibility) |
| Single admin session | Cookie session + CSRF; Argon2id password; agent credentials never accepted on admin routes |

## Credential lifecycle

1. **Enrollment token**: short TTL, single use, created by admin.
2. **Device credential**: long-lived secret returned at enroll; stored `0600` on agent host.
3. **Rotation**: admin API `POST /devices/{id}/rotate-credential` (planned); agent picks up new secret on next successful response or via config revision over WSS.
4. **Revocation**: mark device disabled; server returns 401 on ingest; agent logs and stops pushing until re-enroll.

## Admin access (single admin)

v1 has exactly **one** admin account. There is no username field and no multi-user RBAC.

### Bootstrap

```bash
printf '%s' "$ADMIN_PASSWORD" | server init-admin --config /etc/server-monitor/server.yaml --password-stdin
```

- Password is **only** accepted via stdin (`--password-stdin` required). Never via argv or YAML.
- Minimum **12** characters; maximum **1024** bytes.
- Opens and migrates the SQLite database, then inserts the admin row **only if none exists**.
- Repeat initialization is rejected (no silent password replace).
- Password is stored as salted **Argon2id** (same parameter encoding as agent credentials). Plaintext and hashes are never printed.

### HTTP authentication

| Endpoint | Auth | Purpose |
|----------|------|---------|
| `GET /api/v1/auth/status` | none | `{"initialized": bool}` |
| `POST /api/v1/auth/login` | none | Body `{"password":"..."}` only; sets `sm_session` cookie; returns CSRF token |
| `GET /api/v1/auth/session` | session cookie | `authenticated` + expiry; no CSRF rotation |
| `POST /api/v1/auth/logout` | session + `X-CSRF-Token` | Revokes session and clears cookie |

Session cookie: `sm_session`, **HttpOnly**, **Secure** (production), **SameSite=Lax**, **Path=/**. CSRF cookie: `sm_csrf`, readable by the client, **Secure**, **SameSite=Strict**, **Path=/**. The header, CSRF cookie, and session-bound database hash must all match. Default TTL is **12 hours**. Only SHA-256 token hashes are stored in `admin_sessions`.

Login is rate-limited in-process by **direct peer** `RemoteAddr` (default 10/minute), with stale-key cleanup. `X-Forwarded-For` is **not** trusted. This limiter is defense-in-depth; the TLS reverse proxy must also enforce a distributed/source-aware login rate limit. Failed logins return a generic `401 invalid_credentials`. Agent `Authorization` headers never authenticate admin routes.

State-changing admin methods require constant-time validation of `X-CSRF-Token` against the session's CSRF hash. `/api/v1/admin/*` middleware accepts **only** the session cookie; agent `Authorization` is never accepted.

Auth request bodies are limited to **64 KiB** strict JSON (`additionalProperties` rejected).

### Audit events

Useful actions recorded in `audit_events` (no passwords/hashes/tokens in details):

- `admin_initialized`
- `login_success` / `login_failure`
- `logout`
- `token_created` (ttl_seconds / label / source_ip only; raw token never logged)
- `agent_revoked` (actor, agent id, source_ip)

Details include a bounded `source_ip` from the direct peer only.

## Webhooks

Markdown payloads may include hostnames and metric values. Webhook URLs for Feishu/DingTalk/Discord/Slack often embed tokens — treat as secrets ([alerts](alerts.md)).

## Public status page

The public status page (`/`) and its unauthenticated API (`/public/v1/*`) are **off by default**. Nothing is exposed until an admin turns on the site-wide `public_page_enabled` master switch **and** marks individual nodes public. The design assumes a hostile anonymous internet audience.

**No write surface.** Every `/public/v1/*` route is read-only `GET`. There is no anonymous mutation path: enabling the page, editing profiles, and creating probe targets all require an authenticated admin session on `/api/v1/admin/*` with CSRF. Agent credentials are never accepted here either.

**Sensitive fields are physically absent, not filtered.** Public responses are built from dedicated projection structs (`PublicNodeView` / `PublicNodeDetail` / `PublicDiskView`) that have **no field** for `hostname`, `agent_id`, credential, probe target `address`, or webhook data. The projection copies only presentation values (alias, region, online/status, rounded utilization, rates, traffic, chosen mount labels), so there is no code path by which a raw identifier or address can reach an anonymous client — a missing field cannot leak, unlike an allowlist that must be maintained.

**Node identity is a one-way alias.** Public URLs key on `public_id = base32(HMAC-SHA256(secret, agent_id))[:12]`, not the internal `agent_id`. The HMAC secret (`public_id_secret`, random 32 bytes) is lazily created in `site_settings`, is immutable through the update API, and is never returned by any endpoint. The mapping is not reversible without the secret, so a public ID does not disclose the enrollment UUID or let an observer enumerate the fleet.

**Master switch is indistinguishable when off.** When `public_page_enabled` is false, data routes and unknown `/public/v1/*` paths return the **same** JSON `404` body, so a probe cannot tell "disabled" from "no such node". Only the theme route stays reachable (the login page needs its colors) and it carries visual fields only.

**Abuse controls.** All public routes share an in-process fixed-window rate limit of **60 requests/minute per direct peer IP** (`X-Forwarded-For` is not trusted; enforce a distributed limit at the reverse proxy too). Data routes are served from a short **2-second** response cache keyed by path+query, so a burst of anonymous reads collapses onto one database query window rather than amplifying load. Latency queries default to a bounded 1-hour window.

**Probe targets are configuration, not commands.** Probe destinations are TCP `host:port` values an admin sets per node (≤5 each). The agent only ever TCP-dials `Address`; there is no exec/shell/file channel (see [protocol](protocol.md)). Ingested probe samples are persisted only when the `target_id` belongs to the authenticated agent (ownership guard), so a compromised agent cannot fabricate samples against another node's targets. Probe samples are covered by the same 7-day retention as metrics.

**Background image.** A configured `bg_url` must be an `https` URL (rejected otherwise), so the public page never mixes in plaintext-HTTP asset loads.

The agent posture is unchanged by this feature: still **no inbound listener**, **no elevated privileges**, outbound-only.

## Privacy and data retention

- **7 days** retention limits exposure window.
- Metric timestamps more than **5 minutes in the future** are rejected. Online derivation also ignores stored `last_seen`/latest timestamps beyond that skew bound as defense in depth.
- Monthly traffic settings do not log full payload bodies by default (implementation should avoid verbose HTTP debug in production).

## Reporting vulnerabilities

Document a contact method when the project is published; until then, report to repository maintainers privately.

## Session revocation semantics

Revocation prevents subsequent requests after the session row is deleted. A request that already passed authentication may finish (standard in-flight request semantics). Security-sensitive state-changing store transactions (`token_created`, `agent_revoked`) re-check that the session remains valid immediately before committing; if logout commits first, the mutation is rejected with session-not-found.
