// Public overview: summary stats + node card grid with per-visitor card style.
import { useQuery } from '@tanstack/react-query'
import { getPublicNodes, getPublicSummary, isPublicApiError } from '../../api/publicClient'
import { NodeCard } from '../../components/NodeCard'
import { CardStyleToggle, useCardStyle } from '../../components/CardStyleToggle'

const POLL_MS = 10_000

export function PublicOverviewPage() {
  const summaryQuery = useQuery({
    queryKey: ['public-summary'],
    queryFn: getPublicSummary,
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
  })
  const nodesQuery = useQuery({
    queryKey: ['public-nodes'],
    queryFn: getPublicNodes,
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
  })
  const [style, setStyle] = useCardStyle()

  // Master switch off: the API answers 404 for the whole public surface.
  const disabled =
    (isPublicApiError(nodesQuery.error) && nodesQuery.error.isNotFound) ||
    (isPublicApiError(summaryQuery.error) && summaryQuery.error.isNotFound)

  if (disabled) {
    return (
      <div className="page">
        <div className="empty-state panel" role="status">
          <p className="muted" style={{ margin: 0 }}>
            此页面未开放
          </p>
        </div>
      </div>
    )
  }

  const summary = summaryQuery.data
  const nodes = nodesQuery.data ?? []

  return (
    <div className="page">
      <div className="stats" aria-label="节点概览">
        <div className="stat">
          <div className="stat-label">在线</div>
          <div className="stat-value">{summary?.online ?? '—'}</div>
        </div>
        <div className="stat">
          <div className="stat-label">离线</div>
          <div className="stat-value">{summary?.offline ?? '—'}</div>
        </div>
        <div className="stat">
          <div className="stat-label">告警</div>
          <div className="stat-value">{summary?.attention ?? '—'}</div>
        </div>
        <div className="stat">
          <div className="stat-label">总数</div>
          <div className="stat-value">{summary?.total ?? '—'}</div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <div className="panel-title">节点</div>
          <CardStyleToggle value={style} onChange={setStyle} />
        </div>
        <div className="panel-body stack">
          {nodesQuery.isLoading && (
            <div className="stack" aria-busy="true" aria-label="加载中">
              <div className="skeleton" style={{ height: '3.5rem' }} />
              <div className="skeleton" style={{ height: '3.5rem' }} />
            </div>
          )}

          {nodesQuery.isError && !disabled && (
            <div className="alert alert-error" role="alert">
              加载失败：{nodesQuery.error.message}
            </div>
          )}

          {!nodesQuery.isLoading && !nodesQuery.isError && nodes.length === 0 && (
            <div className="empty-state">
              <p className="muted" style={{ margin: 0 }}>
                暂无公开节点
              </p>
            </div>
          )}

          {nodes.length > 0 && (
            <div className={style === 'compact' ? 'public-node-list' : 'public-node-grid'}>
              {nodes.map((n) => (
                <NodeCard key={n.public_id} node={n} variant={style} />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
