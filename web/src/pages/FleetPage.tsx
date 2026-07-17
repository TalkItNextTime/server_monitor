import { useMemo, useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import type { UseQueryResult } from '@tanstack/react-query'
import type { AgentView, AgentsListResponse } from '../api/types'
import { StatusBadge } from '../components/StatusBadge'
import { agentFleetState, summarizeFleet, type FleetState } from '../lib/agentStatus'
import { formatBytes, formatPercent, formatRate, formatRelative } from '../lib/format'

type OutletCtx = {
  agents: AgentView[]
  agentsQuery: UseQueryResult<AgentsListResponse, Error>
}

type StatusFilter = 'all' | FleetState

export function FleetPage() {
  const { agents, agentsQuery } = useOutletContext<OutletCtx>()
  const [q, setQ] = useState('')
  const [status, setStatus] = useState<StatusFilter>('all')

  const summary = useMemo(() => summarizeFleet(agents), [agents])

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return agents
      .filter((a) => {
        if (status !== 'all' && agentFleetState(a) !== status) return false
        if (!needle) return true
        return (
          a.hostname.toLowerCase().includes(needle) ||
          a.id.toLowerCase().includes(needle) ||
          a.os.toLowerCase().includes(needle)
        )
      })
      .sort((a, b) => a.hostname.localeCompare(b.hostname))
  }, [agents, q, status])

  return (
    <div className="page">
      <div className="stats" aria-label="Fleet summary">
        <div className="stat">
          <div className="stat-label">Online</div>
          <div className="stat-value">{summary.online}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Offline</div>
          <div className="stat-value">{summary.offline}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Attention</div>
          <div className="stat-value">{summary.attention}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Total</div>
          <div className="stat-value">{summary.total}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Fleet RX</div>
          <div className="stat-value">{formatRate(summary.rx)}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Fleet TX</div>
          <div className="stat-value">{formatRate(summary.tx)}</div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <div className="panel-title">Fleet</div>
          <div className="row">
            <label className="sr-only" htmlFor="fleet-search">
              Search agents
            </label>
            <input
              id="fleet-search"
              type="search"
              placeholder="Search hostname / id"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              style={{ minWidth: '14rem' }}
            />
            <label className="sr-only" htmlFor="fleet-status">
              Status filter
            </label>
            <select
              id="fleet-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as StatusFilter)}
            >
              <option value="all">All statuses</option>
              <option value="online">Online</option>
              <option value="offline">Offline</option>
              <option value="attention">Attention</option>
              <option value="critical">Critical</option>
              <option value="revoked">Revoked</option>
            </select>
            <Link className="btn btn-primary btn-sm" to="/admin/enroll">
              Create enrollment token
            </Link>
          </div>
        </div>
        <div className="panel-body stack">
          {agentsQuery.isLoading && (
            <div className="stack" aria-busy="true" aria-label="Loading agents">
              <div className="skeleton" style={{ height: '3.5rem' }} />
              <div className="skeleton" style={{ height: '3.5rem' }} />
            </div>
          )}

          {agentsQuery.isError && (
            <div className="alert alert-error" role="alert">
              Failed to load agents: {agentsQuery.error.message}
            </div>
          )}

          {!agentsQuery.isLoading && agents.length === 0 && (
            <div className="empty-state">
              <h2 className="display" style={{ fontSize: '1.15rem' }}>
                No agents enrolled
              </h2>
              <p className="muted">
                Create a one-time enrollment token, then run agent enroll with --token-stdin on each
                host.
              </p>
              <Link className="btn btn-primary" to="/admin/enroll">
                Create enrollment token
              </Link>
            </div>
          )}

          {agents.length > 0 && filtered.length === 0 && (
            <div className="empty-state">
              <p className="muted" style={{ margin: 0 }}>
                No agents match the current search/filter.
              </p>
            </div>
          )}

          <div className="agent-grid">
            {filtered.map((a) => (
              <AgentRow key={a.id} agent={a} />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

function AgentRow({ agent }: { agent: AgentView }) {
  const cpu = agent.latest?.cpu_usage_percent
  const mem = agent.latest?.memory?.usage_percent
  const disk = agent.latest?.max_disk_usage_percent
  const rx = agent.latest?.network?.rx_bytes_per_second
  const tx = agent.latest?.network?.tx_bytes_per_second
  const trafficRx = agent.latest?.traffic?.rx_bytes
  const trafficTx = agent.latest?.traffic?.tx_bytes

  return (
    <Link className="agent-card" to={`/admin/agents/${encodeURIComponent(agent.id)}`}>
      <div className="stack" style={{ gap: '0.35rem' }}>
        <div style={{ fontWeight: 600 }}>{agent.hostname}</div>
        <div className="row" style={{ gap: '0.4rem' }}>
          <StatusBadge agent={agent} />
          <span className="faint mono" style={{ fontSize: '0.75rem' }}>
            {agent.os}/{agent.arch}
          </span>
        </div>
        <div className="faint" style={{ fontSize: '0.78rem' }}>
          last seen {formatRelative(agent.last_seen_at)}
        </div>
      </div>
      <div className="metric-block">
        <div className="metric-label">CPU</div>
        <div className="metric-value">{formatPercent(cpu)}</div>
      </div>
      <div className="metric-block">
        <div className="metric-label">Memory</div>
        <div className="metric-value">{formatPercent(mem)}</div>
      </div>
      <div className="metric-block">
        <div className="metric-label">Disk max</div>
        <div className="metric-value">{formatPercent(disk)}</div>
      </div>
      <div className="metric-block">
        <div className="metric-label">RX / TX</div>
        <div className="metric-value">
          {formatRate(rx)} / {formatRate(tx)}
        </div>
      </div>
      <div className="metric-block">
        <div className="metric-label">Cycle traffic</div>
        <div className="metric-value">
          {formatBytes(trafficRx)} / {formatBytes(trafficTx)}
        </div>
      </div>
    </Link>
  )
}
