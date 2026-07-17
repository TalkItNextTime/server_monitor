// Public status page node card. Three visual variants (ring / compact / bars)
// over the same PublicNodeView data. Offline nodes keep their last-known data
// rendered (frozen) under the G2 grey treatment plus a "暂时下线" badge.
import type { CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import type { PublicNodeView } from '../api/publicTypes'
import { formatBytes, formatPercent, formatRate, formatRelative } from '../lib/format'

export type CardStyle = 'ring' | 'compact' | 'bars'

export function regionFlag(code?: string): string {
  if (!code || code.length !== 2) return ''
  const upper = code.toUpperCase()
  const a = upper.charCodeAt(0) - 65
  const b = upper.charCodeAt(1) - 65
  if (a < 0 || a > 25 || b < 0 || b > 25) return ''
  const base = 0x1f1e6
  return String.fromCodePoint(base + a, base + b)
}

function percentColor(pct: number): string {
  if (pct >= 95) return 'var(--status-critical)'
  if (pct >= 90) return 'var(--status-warning)'
  return 'var(--brand)'
}

const statusDotColor: Record<PublicNodeView['status'], string> = {
  online: 'var(--status-good)',
  attention: 'var(--status-warning)',
  critical: 'var(--status-critical)',
  offline: 'var(--status-offline)',
}

const meterLabels: Record<string, string> = {
  rx: '月流量（下行）',
  tx: '月流量（上行）',
  total: '月流量（合计）',
}

function trafficLabel(meter?: string): string {
  return meterLabels[meter ?? 'total'] ?? '月流量（合计）'
}

function clampPct(n?: number): number {
  if (n == null || !Number.isFinite(n)) return 0
  return Math.min(100, Math.max(0, n))
}

function RingGauge({ label, percent }: { label: string; percent?: number }) {
  const pct = clampPct(percent)
  const style = {
    '--ring-pct': pct,
    '--ring-color': percent == null ? 'var(--surface-inset)' : percentColor(pct),
  } as CSSProperties
  return (
    <div className="ring-gauge-block">
      <div className="ring-gauge" style={style} role="img" aria-label={`${label} ${formatPercent(percent)}`}>
        <div className="ring-gauge-inner">{formatPercent(percent, 0)}</div>
      </div>
      <div className="ring-gauge-label">{label}</div>
    </div>
  )
}

function LinearBar({ percent, tone }: { percent?: number; tone?: string }) {
  const pct = clampPct(percent)
  const color = tone ?? (percent == null ? 'var(--surface-inset)' : percentColor(pct))
  return (
    <div className="linear-bar" aria-hidden="true">
      <div className="linear-bar-fill" style={{ width: `${pct}%`, background: color }} />
    </div>
  )
}

function trafficPercent(node: PublicNodeView): number | undefined {
  const used = node.traffic_used_bytes
  const limit = node.traffic_limit_bytes
  if (used == null || !limit || limit <= 0) return undefined
  return (used / limit) * 100
}

function TrafficRow({ node }: { node: PublicNodeView }) {
  const used = node.traffic_used_bytes
  const limit = node.traffic_limit_bytes
  const pct = trafficPercent(node)
  if (used == null) return null
  return (
    <div className="node-card-traffic">
      <div className="node-card-traffic-head">
        <span className="node-card-metric-label">{trafficLabel(node.traffic_meter)}</span>
        <span className="node-card-metric-value">
          {formatBytes(used)}
          {limit && limit > 0 ? ` / ${formatBytes(limit)}` : ''}
        </span>
      </div>
      {pct != null ? <LinearBar percent={pct} tone="var(--status-good)" /> : null}
    </div>
  )
}

function SpeedRow({ node }: { node: PublicNodeView }) {
  return (
    <div className="node-card-speeds">
      <span title="上行速率">↑ {formatRate(node.tx_bps)}</span>
      <span title="下行速率">↓ {formatRate(node.rx_bps)}</span>
    </div>
  )
}

function OfflineBadge({ lastTS }: { lastTS?: string }) {
  return <span className="node-card-offline-badge">暂时下线 · {formatRelative(lastTS)}</span>
}

function CardHeader({ node }: { node: PublicNodeView }) {
  const flag = regionFlag(node.region)
  return (
    <div className="node-card-header">
      <span
        className="node-card-status-dot"
        style={{ background: statusDotColor[node.status] ?? 'var(--status-offline)' }}
        aria-hidden="true"
      />
      <span className="node-card-alias">{node.alias}</span>
      {flag ? (
        <span className="node-card-flag" title={node.region} aria-label={node.region}>
          {flag}
        </span>
      ) : null}
    </div>
  )
}

function RingVariant({ node }: { node: PublicNodeView }) {
  return (
    <>
      <CardHeader node={node} />
      <div className="node-card-rings">
        <RingGauge label="CPU" percent={node.cpu_percent} />
        <RingGauge label="内存" percent={node.mem_percent} />
        <RingGauge label="磁盘" percent={node.disk_percent} />
      </div>
      <div className="node-card-footer">
        <SpeedRow node={node} />
        <TrafficRow node={node} />
      </div>
    </>
  )
}

function CompactVariant({ node }: { node: PublicNodeView }) {
  return (
    <>
      <CardHeader node={node} />
      <SpeedRow node={node} />
      <div className="node-card-compact-bars">
        <div className="node-card-compact-metric">
          <span className="node-card-metric-label">CPU</span>
          <LinearBar percent={node.cpu_percent} />
          <span className="node-card-metric-value">{formatPercent(node.cpu_percent, 0)}</span>
        </div>
        <div className="node-card-compact-metric">
          <span className="node-card-metric-label">内存</span>
          <LinearBar percent={node.mem_percent} />
          <span className="node-card-metric-value">{formatPercent(node.mem_percent, 0)}</span>
        </div>
      </div>
      <TrafficRow node={node} />
    </>
  )
}

function BarRow({ label, percent }: { label: string; percent?: number }) {
  return (
    <div className="node-card-bar-row">
      <span className="node-card-metric-label">{label}</span>
      <LinearBar percent={percent} />
      <span className="node-card-metric-value">{formatPercent(percent)}</span>
    </div>
  )
}

function BarsVariant({ node }: { node: PublicNodeView }) {
  return (
    <>
      <CardHeader node={node} />
      <div className="node-card-bars-list">
        <BarRow label="CPU" percent={node.cpu_percent} />
        <BarRow label="内存" percent={node.mem_percent} />
        <BarRow label="磁盘" percent={node.disk_percent} />
      </div>
      <TrafficRow node={node} />
      <SpeedRow node={node} />
    </>
  )
}

export function NodeCard({ node, variant }: { node: PublicNodeView; variant: CardStyle }) {
  const offline = !node.online
  const classes = ['node-card', `node-card--${variant}`]
  if (offline) classes.push('node-card--offline')
  return (
    <Link to={`/nodes/${node.public_id}`} className={classes.join(' ')}>
      {variant === 'compact' ? (
        <CompactVariant node={node} />
      ) : variant === 'bars' ? (
        <BarsVariant node={node} />
      ) : (
        <RingVariant node={node} />
      )}
      {offline ? <OfflineBadge lastTS={node.last_sample_ts} /> : null}
    </Link>
  )
}
