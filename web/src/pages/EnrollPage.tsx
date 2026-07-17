import { useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { api } from '../api/client'
import { isAPIError } from '../api/errors'
import { formatDateTime } from '../lib/format'

const PRESETS = [
  { label: '15 minutes', seconds: 15 * 60 },
  { label: '1 hour', seconds: 3600 },
  { label: '6 hours', seconds: 6 * 3600 },
  { label: '24 hours', seconds: 86400 },
]

export function EnrollPage() {
  const [ttlMode, setTtlMode] = useState<'preset' | 'custom'>('preset')
  const [preset, setPreset] = useState(3600)
  const [customTtl, setCustomTtl] = useState(3600)
  const [label, setLabel] = useState('')
  const [issued, setIssued] = useState<{
    token: string
    expires_at: string
    id: string
  } | null>(null)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const createMut = useMutation({
    mutationFn: () => {
      const ttl = ttlMode === 'preset' ? preset : customTtl
      return api.createEnrollmentToken({
        ttl_seconds: ttl,
        label: label.trim() || undefined,
      })
    },
    onSuccess: (res) => {
      setIssued(res)
      setError(null)
      setCopied(false)
    },
    onError: (err) => {
      if (isAPIError(err)) {
        if (err.isForbidden) setError('CSRF validation failed. Refresh the page and try again.')
        else if (err.isRateLimited) setError('Too many token creations. Wait and retry.')
        else setError(err.message)
      } else {
        setError('Token creation failed.')
      }
    },
  })

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    const ttl = ttlMode === 'preset' ? preset : customTtl
    if (ttl < 60 || ttl > 86400) {
      setError('TTL must be between 60 and 86400 seconds.')
      return
    }
    createMut.mutate()
  }

  async function copyToken() {
    if (!issued) return
    try {
      await navigator.clipboard.writeText(issued.token)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  const enrollSnippet = issued
    ? `printf '%s' '${issued.token}' | ./agent enroll \\\n  --server https://monitor.example.com \\\n  --token-stdin \\\n  --state-dir /var/lib/server-monitor`
    : ''

  return (
    <div className="page">
      <div className="panel" style={{ maxWidth: '40rem' }}>
        <div className="panel-header">
          <div className="panel-title">Enrollment token</div>
          <span className="muted">one-time · raw shown once</span>
        </div>
        <form className="panel-body stack" onSubmit={(e) => void onSubmit(e)}>
          <div className="field">
            <label htmlFor="ttl-mode">TTL</label>
            <div className="row">
              <select
                id="ttl-mode"
                value={ttlMode}
                onChange={(e) => setTtlMode(e.target.value as 'preset' | 'custom')}
              >
                <option value="preset">Preset</option>
                <option value="custom">Custom seconds</option>
              </select>
              {ttlMode === 'preset' ? (
                <select
                  aria-label="TTL preset"
                  value={preset}
                  onChange={(e) => setPreset(Number(e.target.value))}
                >
                  {PRESETS.map((p) => (
                    <option key={p.seconds} value={p.seconds}>
                      {p.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="number"
                  min={60}
                  max={86400}
                  value={customTtl}
                  onChange={(e) => setCustomTtl(Number(e.target.value))}
                  aria-label="Custom TTL seconds"
                />
              )}
            </div>
          </div>

          <div className="field">
            <label htmlFor="token-label">Label (optional)</label>
            <input
              id="token-label"
              maxLength={128}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="rack-a / edge-01"
            />
          </div>

          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}

          <button type="submit" className="btn btn-primary" disabled={createMut.isPending}>
            {createMut.isPending ? 'Creating…' : 'Create token'}
          </button>
        </form>
      </div>

      {issued && (
        <div className="panel" style={{ maxWidth: '40rem' }}>
          <div className="panel-header">
            <div className="panel-title">Token issued</div>
            <span className="muted">expires {formatDateTime(issued.expires_at)}</span>
          </div>
          <div className="panel-body stack">
            <div className="alert alert-warn" role="status">
              This raw token is shown <strong>once</strong>. Copy it now. Only the hash is stored
              server-side.
            </div>
            <div className="token-once" data-testid="raw-token">
              {issued.token}
            </div>
            <div className="row">
              <button type="button" className="btn" onClick={() => void copyToken()}>
                {copied ? 'Copied' : 'Copy token'}
              </button>
              <span className="muted mono" style={{ fontSize: '0.8rem' }}>
                id {issued.id}
              </span>
            </div>
            <div className="field">
              <label>Agent enroll snippet</label>
              <pre className="token-once" data-testid="enroll-snippet">
                {enrollSnippet}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
