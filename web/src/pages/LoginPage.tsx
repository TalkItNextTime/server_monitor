import { useState, type FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { isAPIError } from '../api/errors'
import { useAuth } from '../hooks/useAuth'

export function LoginPage() {
  const { authenticated, initialized, loading, login } = useAuth()
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  if (!loading && authenticated) {
    return <Navigate to="/admin" replace />
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setSubmitting(true)
    try {
      await login(password)
      navigate('/admin', { replace: true })
    } catch (err) {
      if (isAPIError(err)) {
        if (err.isRateLimited) {
          setError('Too many login attempts. Wait a minute and try again.')
        } else if (err.status === 401) {
          setError('Invalid credentials.')
        } else {
          setError(err.message || 'Login failed.')
        }
      } else {
        setError('Login failed.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="login-page">
      <div className="login-card panel">
        <div className="panel-header">
          <div className="panel-title">server-monitor</div>
          <span className="muted">operator login</span>
        </div>
        <form className="panel-body" onSubmit={(e) => void onSubmit(e)} noValidate>
          {initialized === false && (
            <div className="alert alert-warn" role="status">
              <strong>Admin not initialized.</strong>
              <p className="muted" style={{ margin: '0.4rem 0 0' }}>
                Create the single admin account on the host with the CLI (password via stdin). Web
                password initialization is not available.
              </p>
              <pre className="token-once" style={{ marginTop: '0.65rem' }}>
                {`printf '%s' "$ADMIN_PASSWORD" | ./server init-admin \\
  --config /etc/server-monitor/server.yaml \\
  --password-stdin`}
              </pre>
            </div>
          )}

          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              minLength={12}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting || initialized === false}
              aria-describedby={error ? 'login-error' : undefined}
            />
          </div>

          {error && (
            <div id="login-error" className="alert alert-error" role="alert">
              {error}
            </div>
          )}

          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting || initialized === false || password.length < 12}
          >
            {submitting ? 'Signing in…' : 'Sign in'}
          </button>

          <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>
            Single-admin session. Password-only — no username field.
          </p>
        </form>
      </div>
    </div>
  )
}
