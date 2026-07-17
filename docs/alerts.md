# Alerts

See also: [configuration](configuration.md), [protocol](protocol.md), [openapi.yaml](api/openapi.yaml).

## Model

- **Rules** tie metric thresholds or absence (heartbeat) to **targets**.
- Notifications are **Markdown** bodies POSTed to webhook URLs.
- v1 targets: **generic**, **Feishu**, **DingTalk**, **Discord**, **Slack** (adapter wraps Markdown into vendor JSON).

## Target types

| Type | Delivery | Notes |
|------|----------|-------|
| `generic` | HTTP POST JSON `{ "text": "<markdown>" }` or raw `text/markdown` | User-defined receiver |
| `feishu` | Feishu bot webhook | Card or text derived from Markdown subset |
| `dingtalk` | DingTalk robot | Markdown message type where supported |
| `discord` | Discord webhook | `content` or embed from Markdown |
| `slack` | Slack incoming webhook | `text` + mrkdwn conversion |

Configure multiple targets per rule; failures retry with backoff (implementation detail).

## Example Markdown body

```markdown
**[server-monitor]** CPU high on `web-03`

- **metric**: cpu.usage_pct
- **value**: 92.4 (threshold 85)
- **since**: 2026-07-13T10:00:00Z
- [dashboard](https://monitor.example.com/devices/...)
```

## Built-in alert kinds (planned)

1. **Threshold**: metric above/below limit for N consecutive samples.
2. **Heartbeat**: no push for M × `sample_interval` (default M=3).
3. **Traffic**: monthly byte counter over [configuration](configuration.md) threshold.
4. **Capacity**: agent count approaches `MAX_AGENTS` (95+).

## Deduplication

Same rule + device should not notify more than once per **dedupe window** (default 15 minutes) unless severity escalates.

## Security

Webhook URLs contain secrets — store server-side only; never return full URL in admin API list (mask query tokens).

## Delivery pipeline (`internal/server/notify`)

1. `alerts.Engine` emits rows into `alert_events` with `delivery_status='pending'`.
2. A background worker in `cmd/server` calls `notify.Service.DeliverEvents` every ~15s.
3. Events are leased atomically via `store.ClaimAlertEvents` with a 30s lease.
4. The service loads enabled channels, renders one Markdown payload per event,
   and dispatches per-channel using kind-specific adapters.
5. Successful deliveries mark `delivered_at`; hard failures release the lease so
   the row is retried on the next cycle.

### Encryption at rest

Every webhook URL and per-channel signing secret is encrypted with AES-256-GCM
using the server master key (`SM_MASTER_KEY`). Only the notify service touches
plaintext, and only for one dispatch attempt at a time.

### Adapter envelopes (never contain the destination URL)

Generic:

```json
{
  "title": "🔥 [FIRING] cpu web-01",
  "state": "firing",
  "icon":  "🔥",
  "markdown": "**🔥 [FIRING] cpu web-01**\n\n- Rule: `cpu` …",
  "text":  "🔥 [FIRING] cpu web-01\n\n- Rule: cpu …"
}
```

Feishu (`msg_type=interactive` card with a `markdown` element).
DingTalk (`msgtype=markdown`; signature added via query when a signing secret is
configured). Discord (`content` capped at 1900 chars with mentions disabled).
Slack (`text` fallback + `blocks[]` mrkdwn section).

### Retry policy

- Per-attempt timeout: 10 seconds.
- 4xx (except 429) → drop the event.
- 5xx / network / 429 → retry up to 3 attempts with jittered exponential backoff
  capped at ~8 seconds per sleep, interruptible by shutdown.

### Test delivery

`POST /api/v1/admin/notify/channels/{id}/test` synthesises a firing alert and
runs it through the pipeline. Responses only include outcome, attempts and HTTP
status — never the URL or secret material.