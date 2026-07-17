// Public node detail: info blocks + multi-target latency chart.
import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import {
  getPublicLatency,
  getPublicNodeDetail,
  isPublicApiError,
} from '../../api/publicClient'
import { PublicLatencyChart } from '../../components/PublicLatencyChart'
import { regionFlag } from '../../components/NodeCard'
import type { PublicNodeView } from '../../api/publicTypes'
import { formatBytes, formatPercent, formatRate, formatUptime } from '../../lib/format'

const POLL_MS = 10_000

const statusLabels: Record<PublicNodeView['status'], string> = {
  online: '在线',
  attention: '告警',
  critical: '严重',
  offline: '离线',
}

const statusDotColor: Record<PublicNodeView['status'], string> = {
  online: 'var(--status-good)',
  attention: 'var(--status-warning)',
  critical: 'var(--status-critical)',
  offline: 'var(--status-offline)',
}

export function PublicNodeDetailPage() {
  const { pid } = useParams()

  const detailQuery = useQuery({
    queryKey: ['public-node', pid],
    queryFn: () => getPublicNodeDetail(pid!),
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
    enabled: !!pid,
  })
  const latencyQuery = useQuery({
    queryKey: ['public-latency', pid],
    queryFn: () => getPublicLatency(pid!),
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
    enabled: !!pid,
  })

  const notFound = isPublicApiError(detailQuery.error) && detailQuery.error.isNotFound
  if (notFound) {
    return (
      <div className="page">
        <Link to="/" className="muted" style={{ fontSize: '0.85rem' }}>
          ← 返回
        </Link>
        <div className="empty-state panel" role="status">
          <p className="muted" style={{ margin: 0 }}>
            节点不存在或未公开
          </p>
        </div>
      </div>
    )
  }

  const node = detailQuery.data
  const series = latencyQuery.data ?? []
  const flag = node ? regionFlag(node.region) : ''

  return (
    <div className="page">
      <div className="stack" style={{ gap: '0.35rem' }}>
        <Link to="/" className="muted" style={{ fontSize: '0.85rem' }}>
          ← 返回
        </Link>
        <div className="row" style={{ gap: '0.5rem', alignItems: 'center' }}>
          {node && (
            <span
              className="node-card-status-dot"
              style={{ background: statusDotColor[node.status] ?? 'var(--status-offline)' }}
              aria-hidden="true"
            />
          )}
          <h1 className="display" style={{ fontSize: '1.45rem', margin: 0 }}>
            {node?.alias ?? '节点'}
          </h1>
          {flag ? (
            <span title={node?.region} aria-label={node?.region}>
              {flag}
            </span>
          ) : null}
          {node && <span className="muted">{statusLabels[node.status] ?? node.status}</span>}
        </div>
      </div>

      {detailQuery.isError && !notFound && (
        <div className="alert alert-error" role="alert">
          加载失败：{detailQuery.error.message}
        </div>
      )}

      {node && (
        <div className="panel">
          <div className="panel-header">
            <div className="panel-title">概览</div>
          </div>
          <div className="panel-body">
            <div className="stats">
              <div className="stat">
                <div className="stat-label">CPU</div>
                <div className="stat-value">{formatPercent(node.cpu_percent)}</div>
              </div>
              <div className="stat">
                <div className="stat-label">内存</div>
                <div className="stat-value" style={{ fontSize: '1rem' }}>
                  {formatPercent(node.mem_percent)}
                  {node.mem_used_bytes != null && node.mem_total_bytes != null ? (
                    <span className="faint" style={{ display: 'block', fontSize: '0.8rem' }}>
                      {formatBytes(node.mem_used_bytes)} / {formatBytes(node.mem_total_bytes)}
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="stat">
                <div className="stat-label">磁盘</div>
                <div className="stat-value">{formatPercent(node.disk_percent)}</div>
              </div>
              <div className="stat">
                <div className="stat-label">时区</div>
                <div className="stat-value" style={{ fontSize: '1rem' }}>
                  {node.timezone || '—'}
                </div>
              </div>
              <div className="stat">
                <div className="stat-label">运行时间</div>
                <div className="stat-value" style={{ fontSize: '1rem' }}>
                  {formatUptime(node.uptime_seconds)}
                </div>
              </div>
              <div className="stat">
                <div className="stat-label">速率 ↑ / ↓</div>
                <div className="stat-value" style={{ fontSize: '0.95rem' }}>
                  {formatRate(node.tx_bps)} / {formatRate(node.rx_bps)}
                </div>
              </div>
              <div className="stat">
                <div className="stat-label">月流量</div>
                <div className="stat-value" style={{ fontSize: '0.95rem' }}>
                  {formatBytes(node.traffic_used_bytes)}
                  {node.traffic_limit_bytes && node.traffic_limit_bytes > 0
                    ? ` / ${formatBytes(node.traffic_limit_bytes)}`
                    : ''}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {node && (
        <div className="panel">
          <div className="panel-header">
            <div className="panel-title">磁盘</div>
          </div>
          <div className="panel-body">
            {!node.disks?.length ? (
              <p className="muted" style={{ margin: 0 }}>
                暂无磁盘数据
              </p>
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th>挂载点</th>
                      <th>已用</th>
                      <th>总量</th>
                      <th>使用率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {node.disks.map((d, i) => (
                      <tr key={`${d.mount}-${i}`}>
                        <td className="mono">{d.mount || '—'}</td>
                        <td className="mono">{formatBytes(d.used_bytes)}</td>
                        <td className="mono">{formatBytes(d.total_bytes)}</td>
                        <td className="mono">{formatPercent(d.usage_percent)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      <section className="panel chart-panel" aria-label="延迟">
        <div className="panel-header">
          <div className="panel-title">延迟</div>
        </div>
        <div className="panel-body">
          {latencyQuery.isLoading && (
            <div className="skeleton" style={{ height: '14rem' }} aria-busy="true" />
          )}
          {!latencyQuery.isLoading && series.length === 0 && (
            <div className="empty-state">
              <p className="muted" style={{ margin: 0 }}>
                暂无探测数据
              </p>
            </div>
          )}
          {!latencyQuery.isLoading && series.length > 0 && <PublicLatencyChart series={series} />}
        </div>
      </section>
    </div>
  )
}
