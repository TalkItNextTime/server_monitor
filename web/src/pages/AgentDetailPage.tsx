import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import { isAPIError } from '../api/errors'
import type { AgentProfileInput } from '../api/types'
import { StatusBadge } from '../components/StatusBadge'
import { regionFlag } from '../components/NodeCard'
import {
  MetricChart,
  cpuSeries,
  memSeries,
  netSeries,
} from '../components/MetricChart'
import {
  formatBytes,
  formatDateTime,
  formatPercent,
  formatRate,
  formatRelative,
} from '../lib/format'

type RangeKey = '1h' | '6h' | '24h' | '7d'

const RANGES: { key: RangeKey; label: string; ms: number; step: string }[] = [
  { key: '1h', label: '1h', ms: 3600_000, step: '15s' },
  { key: '6h', label: '6h', ms: 6 * 3600_000, step: '1m' },
  { key: '24h', label: '24h', ms: 24 * 3600_000, step: '5m' },
  { key: '7d', label: '7d', ms: 7 * 24 * 3600_000, step: '1h' },
]

export function AgentDetailPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [range, setRange] = useState<RangeKey>('1h')
  const [step, setStep] = useState<string>('')
  const [revokeOpen, setRevokeOpen] = useState(false)
  const [confirmHost, setConfirmHost] = useState('')
  const [revokeError, setRevokeError] = useState<string | null>(null)

  const [profileDraft, setProfileDraft] = useState<AgentProfileInput | null>(null)
  const [profileError, setProfileError] = useState<string | null>(null)
  const [profileSaved, setProfileSaved] = useState(false)
  const [newTargetLabel, setNewTargetLabel] = useState('')
  const [newTargetAddress, setNewTargetAddress] = useState('')
  const [targetError, setTargetError] = useState<string | null>(null)

  const rangeDef = RANGES.find((r) => r.key === range) ?? RANGES[0]
  const effectiveStep = step || rangeDef.step

  const queryWindow = useMemo(() => {
    const to = new Date()
    const from = new Date(to.getTime() - rangeDef.ms)
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      step: effectiveStep,
    }
  }, [rangeDef, effectiveStep])

  const agentQuery = useQuery({
    queryKey: ['agent', id],
    queryFn: ({ signal }) => api.getAgent(id, signal),
    enabled: Boolean(id),
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  })

  const metricsQuery = useQuery({
    queryKey: ['agent-metrics', id, queryWindow.from, queryWindow.to, queryWindow.step],
    queryFn: ({ signal }) => api.agentMetrics(id, queryWindow, signal),
    enabled: Boolean(id),
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  })

  const revokeMut = useMutation({
    mutationFn: () => api.revokeAgent(id),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['agents'] })
      await qc.invalidateQueries({ queryKey: ['agent', id] })
      setRevokeOpen(false)
      navigate('/admin')
    },
    onError: (err) => {
      if (isAPIError(err)) {
        if (err.isForbidden) setRevokeError('CSRF validation failed. Refresh and try again.')
        else setRevokeError(err.message)
      } else {
        setRevokeError('Revoke failed.')
      }
    },
  })

  const profileQuery = useQuery({
    queryKey: ['agent-profile', id],
    queryFn: ({ signal }) => api.getAgentProfile(id, signal),
    enabled: Boolean(id),
  })

  useEffect(() => {
    const p = profileQuery.data
    if (!p) return
    setProfileDraft({
      alias: p.alias,
      region_code: p.region_code,
      public_enabled: p.public_enabled,
      traffic_limit_bytes: p.traffic_limit_bytes,
      traffic_meter: p.traffic_meter,
      sort_weight: p.sort_weight,
    })
  }, [profileQuery.data])

  const profileMut = useMutation({
    mutationFn: (body: AgentProfileInput) => api.putAgentProfile(id, body),
    onSuccess: async () => {
      setProfileError(null)
      setProfileSaved(true)
      await qc.invalidateQueries({ queryKey: ['agent-profile', id] })
    },
    onError: (err) => {
      setProfileSaved(false)
      if (isAPIError(err)) {
        if (err.isForbidden) setProfileError('CSRF 校验失败，请刷新后重试。')
        else setProfileError(err.message)
      } else {
        setProfileError('保存失败。')
      }
    },
  })

  const targetsQuery = useQuery({
    queryKey: ['probe-targets', id],
    queryFn: ({ signal }) => api.listProbeTargets(id, signal),
    enabled: Boolean(id),
  })

  const createTargetMut = useMutation({
    mutationFn: (body: { label: string; address: string }) => api.createProbeTarget(id, body),
    onSuccess: async () => {
      setTargetError(null)
      setNewTargetLabel('')
      setNewTargetAddress('')
      await qc.invalidateQueries({ queryKey: ['probe-targets', id] })
    },
    onError: (err) => {
      if (isAPIError(err)) {
        if (err.isForbidden) setTargetError('CSRF 校验失败，请刷新后重试。')
        else setTargetError(err.message)
      } else {
        setTargetError('添加失败。')
      }
    },
  })

  const deleteTargetMut = useMutation({
    mutationFn: (tid: string) => api.deleteProbeTarget(id, tid),
    onSuccess: async () => {
      setTargetError(null)
      await qc.invalidateQueries({ queryKey: ['probe-targets', id] })
    },
    onError: (err) => {
      if (isAPIError(err)) {
        if (err.isForbidden) setTargetError('CSRF 校验失败，请刷新后重试。')
        else setTargetError(err.message)
      } else {
        setTargetError('删除失败。')
      }
    },
  })

  const agent = agentQuery.data
  const points = metricsQuery.data?.points ?? []
  const targets = targetsQuery.data?.targets ?? []

  const profileServer = profileQuery.data
  const profileChanged =
    profileDraft != null &&
    profileServer != null &&
    (profileDraft.alias !== profileServer.alias ||
      profileDraft.region_code !== profileServer.region_code ||
      profileDraft.public_enabled !== profileServer.public_enabled ||
      profileDraft.traffic_limit_bytes !== profileServer.traffic_limit_bytes ||
      profileDraft.traffic_meter !== profileServer.traffic_meter ||
      profileDraft.sort_weight !== profileServer.sort_weight)

  const cpuColors = resolveSeriesColors()
  const cpu = cpuSeries().map((s) => ({ ...s, color: cpuColors.cpu }))
  const mem = memSeries().map((s) => ({ ...s, color: cpuColors.mem }))
  const net = netSeries().map((s, i) => ({
    ...s,
    color: i === 0 ? cpuColors.rx : cpuColors.tx,
  }))

  function onRevoke(e: FormEvent) {
    e.preventDefault()
    setRevokeError(null)
    if (!agent || confirmHost.trim() !== agent.hostname) {
      setRevokeError('Type the exact hostname to confirm.')
      return
    }
    revokeMut.mutate()
  }

  // Mirror SettingsPage.patch(): every edit clears the saved indicator so it
  // can't reappear when a field is edited then reverted to the server value.
  function patchProfile(next: Partial<AgentProfileInput>) {
    setProfileSaved(false)
    setProfileDraft((d) => (d ? { ...d, ...next } : d))
  }

  function onSaveProfile(e: FormEvent) {
    e.preventDefault()
    if (!profileDraft) return
    setProfileSaved(false)
    setProfileError(null)
    profileMut.mutate(profileDraft)
  }

  function onAddTarget(e: FormEvent) {
    e.preventDefault()
    const address = newTargetAddress.trim()
    if (!address) {
      setTargetError('请填写目标地址。')
      return
    }
    setTargetError(null)
    createTargetMut.mutate({ label: newTargetLabel.trim(), address })
  }

  return (
    <div className="page">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="stack" style={{ gap: '0.25rem' }}>
          <Link to="/admin" className="muted" style={{ fontSize: '0.85rem' }}>
            ← Fleet
          </Link>
          <h1 className="display" style={{ fontSize: '1.45rem' }}>
            {agent?.hostname ?? 'Agent'}
          </h1>
          <div className="row">
            {agent && <StatusBadge agent={agent} />}
            <span className="mono faint" style={{ fontSize: '0.8rem' }}>
              {id}
            </span>
          </div>
        </div>
        <div className="row">
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              setConfirmHost('')
              setRevokeError(null)
              setRevokeOpen(true)
            }}
            disabled={!agent || agent.status === 'revoked'}
          >
            Revoke agent
          </button>
        </div>
      </div>

      {agentQuery.isError && (
        <div className="alert alert-error" role="alert">
          {agentQuery.error.message}
        </div>
      )}

      {agent && (
        <div className="panel">
          <div className="panel-header">
            <div className="panel-title">Identity</div>
            <span className="muted">last seen {formatRelative(agent.last_seen_at)}</span>
          </div>
          <div className="panel-body">
            <div className="stats">
              <div className="stat">
                <div className="stat-label">OS / Arch</div>
                <div className="stat-value" style={{ fontSize: '1rem' }}>
                  {agent.os}/{agent.arch}
                </div>
              </div>
              <div className="stat">
                <div className="stat-label">Version</div>
                <div className="stat-value" style={{ fontSize: '1rem' }}>
                  {agent.agent_version}
                </div>
              </div>
              <div className="stat">
                <div className="stat-label">Status</div>
                <div className="stat-value" style={{ fontSize: '1rem' }}>
                  {agent.status}
                </div>
              </div>
              <div className="stat">
                <div className="stat-label">Created</div>
                <div className="stat-value" style={{ fontSize: '0.95rem' }}>
                  {formatDateTime(agent.created_at)}
                </div>
              </div>
              <div className="stat">
                <div className="stat-label">CPU</div>
                <div className="stat-value">{formatPercent(agent.latest?.cpu_usage_percent)}</div>
              </div>
              <div className="stat">
                <div className="stat-label">Memory</div>
                <div className="stat-value">
                  {formatPercent(agent.latest?.memory?.usage_percent)}
                </div>
              </div>
              <div className="stat">
                <div className="stat-label">RX / TX</div>
                <div className="stat-value" style={{ fontSize: '0.95rem' }}>
                  {formatRate(agent.latest?.network?.rx_bytes_per_second)} /{' '}
                  {formatRate(agent.latest?.network?.tx_bytes_per_second)}
                </div>
              </div>
              <div className="stat">
                <div className="stat-label">Cycle traffic</div>
                <div className="stat-value" style={{ fontSize: '0.95rem' }}>
                  {formatBytes(agent.latest?.traffic?.rx_bytes)} /{' '}
                  {formatBytes(agent.latest?.traffic?.tx_bytes)}
                </div>
              </div>
            </div>
            {agent.latest?.traffic?.cycle_key && (
              <p className="muted mono" style={{ marginTop: '0.75rem', marginBottom: 0 }}>
                cycle {agent.latest.traffic.cycle_key}
              </p>
            )}
            {agent.warnings && agent.warnings.length > 0 && (
              <div className="alert alert-warn" style={{ marginTop: '0.75rem' }}>
                {agent.warnings.join('; ')}
              </div>
            )}
          </div>
        </div>
      )}

      {agent && (
        <div className="panel">
          <div className="panel-header">
            <div className="panel-title">公开展示配置</div>
            {profileQuery.isFetching && <span className="muted">加载中…</span>}
          </div>
          <div className="panel-body stack">
            {profileQuery.isError && (
              <div className="alert alert-error" role="alert">
                {profileQuery.error.message}
              </div>
            )}
            {profileDraft && (
              <form className="stack" onSubmit={onSaveProfile}>
                <div className="field">
                  <label htmlFor="profile-alias">别名</label>
                  <div className="row" style={{ alignItems: 'center' }}>
                    <input
                      id="profile-alias"
                      maxLength={64}
                      placeholder="美国1 / 日本7"
                      value={profileDraft.alias}
                      onChange={(e) => patchProfile({ alias: e.target.value })}
                    />
                    <span aria-hidden="true" style={{ fontSize: '1.35rem', lineHeight: 1 }}>
                      {regionFlag(profileDraft.region_code)}
                    </span>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="profile-region">地区代码</label>
                  <input
                    id="profile-region"
                    maxLength={2}
                    value={profileDraft.region_code}
                    onChange={(e) => patchProfile({ region_code: e.target.value.toUpperCase() })}
                  />
                  <p className="muted" style={{ margin: '0.25rem 0 0', fontSize: '0.85rem' }}>
                    两位大写字母，如 US / JP / CN。
                  </p>
                </div>
                <div className="field">
                  <label htmlFor="profile-public-enabled" className="row" style={{ gap: '0.5rem', cursor: 'pointer' }}>
                    <input
                      id="profile-public-enabled"
                      type="checkbox"
                      checked={profileDraft.public_enabled}
                      onChange={(e) => patchProfile({ public_enabled: e.target.checked })}
                    />
                    <span>在公开页展示此节点</span>
                  </label>
                </div>
                <div className="field">
                  <label htmlFor="profile-traffic-limit">流量上限（字节，0 表示不限）</label>
                  <input
                    id="profile-traffic-limit"
                    type="number"
                    min={0}
                    value={profileDraft.traffic_limit_bytes}
                    onChange={(e) => patchProfile({ traffic_limit_bytes: Number(e.target.value) || 0 })}
                  />
                </div>
                <div className="field">
                  <span className="metric-label">流量计量</span>
                  <div
                    className="segmented"
                    role="group"
                    aria-label="流量计量"
                    style={{ marginTop: '0.35rem' }}
                  >
                    {(
                      [
                        { key: 'rx', label: '下行' },
                        { key: 'tx', label: '上行' },
                        { key: 'total', label: '合计' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        aria-pressed={profileDraft.traffic_meter === opt.key}
                        onClick={() => patchProfile({ traffic_meter: opt.key })}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="profile-sort-weight">排序权重（大者靠前）</label>
                  <input
                    id="profile-sort-weight"
                    type="number"
                    value={profileDraft.sort_weight}
                    onChange={(e) => patchProfile({ sort_weight: Number(e.target.value) || 0 })}
                  />
                </div>
                {profileError && (
                  <div className="alert alert-error" role="alert">
                    {profileError}
                  </div>
                )}
                <div className="row" style={{ alignItems: 'center' }}>
                  <button
                    type="submit"
                    className="btn"
                    disabled={profileMut.isPending || !profileChanged}
                  >
                    {profileMut.isPending ? '保存中…' : '保存'}
                  </button>
                  {profileSaved && !profileChanged && (
                    <span className="muted">已保存</span>
                  )}
                </div>
              </form>
            )}

            <div className="stack" style={{ gap: '0.5rem' }}>
              <div className="metric-label">拨测目标</div>
              {targetsQuery.isError && (
                <div className="alert alert-error" role="alert">
                  {targetsQuery.error.message}
                </div>
              )}
              {targets.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>
                  暂无拨测目标。
                </p>
              ) : (
                <div className="table-wrap">
                  <table className="data">
                    <thead>
                      <tr>
                        <th>标签</th>
                        <th>地址</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {targets.map((t) => (
                        <tr key={t.id}>
                          <td>{t.label || '—'}</td>
                          <td className="mono">{t.address}</td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-sm btn-danger"
                              disabled={deleteTargetMut.isPending}
                              onClick={() => {
                                setTargetError(null)
                                deleteTargetMut.mutate(t.id)
                              }}
                            >
                              删除
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {targetError && (
                <div className="alert alert-error" role="alert">
                  {targetError}
                </div>
              )}
              {targets.length >= 5 ? (
                <p className="muted" style={{ margin: 0 }}>
                  最多 5 个
                </p>
              ) : (
                <form className="row" style={{ alignItems: 'flex-end' }} onSubmit={onAddTarget}>
                  <div className="field">
                    <label htmlFor="target-label">标签（可选）</label>
                    <input
                      id="target-label"
                      value={newTargetLabel}
                      onChange={(e) => setNewTargetLabel(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="target-address">地址</label>
                    <input
                      id="target-address"
                      placeholder="1.1.1.1:443"
                      value={newTargetAddress}
                      onChange={(e) => setNewTargetAddress(e.target.value)}
                    />
                  </div>
                  <button type="submit" className="btn" disabled={createTargetMut.isPending}>
                    {createTargetMut.isPending ? '添加中…' : '添加'}
                  </button>
                </form>
              )}
              <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>
                目标格式 host:port，如 1.1.1.1:443。
              </p>
            </div>
          </div>
        </div>
      )}

      {agent && (
        <div className="panel">
          <div className="panel-header">
            <div className="panel-title">Disks</div>
          </div>
          <div className="panel-body">
            {!agent.latest?.disks?.length ? (
              <p className="muted" style={{ margin: 0 }}>
                No disk samples in latest metrics.
              </p>
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Mount</th>
                      <th>Device</th>
                      <th>FS</th>
                      <th>Used</th>
                      <th>Total</th>
                      <th>Usage</th>
                    </tr>
                  </thead>
                  <tbody>
                    {agent.latest.disks.map((d, i) => (
                      <tr key={`${d.mount}-${i}`}>
                        <td className="mono">{d.mount ?? '—'}</td>
                        <td className="mono">{d.device ?? '—'}</td>
                        <td>{d.fs_type ?? '—'}</td>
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

      {agent && (
        <div className="panel">
          <div className="panel-header">
            <div className="panel-title">Network interfaces</div>
          </div>
          <div className="panel-body">
            {!agent.latest?.nics?.length ? (
              <p className="muted" style={{ margin: 0 }}>
                No NIC samples in latest metrics.
              </p>
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>RX rate</th>
                      <th>TX rate</th>
                      <th>RX total</th>
                      <th>TX total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {agent.latest.nics.map((n, i) => (
                      <tr key={`${n.name}-${i}`}>
                        <td className="mono">{n.name ?? '—'}</td>
                        <td className="mono">{formatRate(n.rx_bytes_per_second)}</td>
                        <td className="mono">{formatRate(n.tx_bytes_per_second)}</td>
                        <td className="mono">{formatBytes(n.rx_bytes_total)}</td>
                        <td className="mono">{formatBytes(n.tx_bytes_total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="panel">
        <div className="panel-header">
          <div className="panel-title">History window</div>
          <div className="row">
            <div className="segmented" role="group" aria-label="Time range">
              {RANGES.map((r) => (
                <button
                  key={r.key}
                  type="button"
                  aria-pressed={range === r.key}
                  onClick={() => {
                    setRange(r.key)
                    setStep('')
                  }}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <label className="sr-only" htmlFor="step-select">
              Step
            </label>
            <select
              id="step-select"
              value={effectiveStep}
              onChange={(e) => setStep(e.target.value)}
            >
              <option value="15s">15s</option>
              <option value="1m">1m</option>
              <option value="5m">5m</option>
              <option value="1h">1h</option>
            </select>
          </div>
        </div>
      </div>

      <MetricChart
        title="CPU"
        points={points}
        series={cpu}
        loading={metricsQuery.isLoading}
        error={metricsQuery.isError ? metricsQuery.error.message : null}
      />
      <MetricChart
        title="Memory"
        points={points}
        series={mem}
        loading={metricsQuery.isLoading}
        error={metricsQuery.isError ? metricsQuery.error.message : null}
      />
      <MetricChart
        title="Network RX / TX"
        points={points}
        series={net}
        loading={metricsQuery.isLoading}
        error={metricsQuery.isError ? metricsQuery.error.message : null}
      />

      {revokeOpen && agent && (
        <div className="modal-backdrop" role="presentation" onClick={() => setRevokeOpen(false)}>
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="revoke-title"
            onClick={(e) => e.stopPropagation()}
          >
            <header>
              <h2 id="revoke-title" className="panel-title" style={{ margin: 0 }}>
                Revoke agent
              </h2>
              <button type="button" className="btn btn-sm" onClick={() => setRevokeOpen(false)}>
                Close
              </button>
            </header>
            <form className="panel-body" onSubmit={(e) => void onRevoke(e)}>
              <p style={{ margin: 0 }}>
                This invalidates the agent credential. Re-enrollment is required to report again.
                Type the hostname <strong className="mono">{agent.hostname}</strong> to confirm.
              </p>
              <div className="field">
                <label htmlFor="confirm-host">Hostname confirmation</label>
                <input
                  id="confirm-host"
                  value={confirmHost}
                  onChange={(e) => setConfirmHost(e.target.value)}
                  autoComplete="off"
                  required
                />
              </div>
              {revokeError && (
                <div className="alert alert-error" role="alert">
                  {revokeError}
                </div>
              )}
              <div className="row">
                <button
                  type="submit"
                  className="btn btn-danger"
                  disabled={revokeMut.isPending || confirmHost !== agent.hostname}
                >
                  {revokeMut.isPending ? 'Revoking…' : 'Confirm revoke'}
                </button>
                <button type="button" className="btn" onClick={() => setRevokeOpen(false)}>
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}

function resolveSeriesColors() {
  const style = getComputedStyle(document.documentElement)
  return {
    cpu: style.getPropertyValue('--series-cpu').trim() || '#2a78d6',
    mem: style.getPropertyValue('--series-mem').trim() || '#4a3aa7',
    rx: style.getPropertyValue('--series-rx').trim() || '#2a78d6',
    tx: style.getPropertyValue('--series-tx').trim() || '#eb6834',
  }
}
