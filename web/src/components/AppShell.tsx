import { useState } from 'react'
import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api/client'
import { useAuth } from '../hooks/useAuth'
import { useTheme } from '../theme/theme'
import { SignalRail } from './SignalRail'

export function AppShell() {
  const { logout, expiresAt } = useAuth()
  const { theme, toggleTheme } = useTheme()
  const navigate = useNavigate()
  const [navOpen, setNavOpen] = useState(false)

  const agentsQuery = useQuery({
    queryKey: ['agents'],
    queryFn: ({ signal }) => api.listAgents(signal),
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  })

  const agents = agentsQuery.data?.agents ?? []

  async function onLogout() {
    await logout()
    navigate('/admin/login', { replace: true })
  }

  return (
    <div className="app-shell">
      <aside className={`app-nav${navOpen ? ' open' : ''}`} aria-label="Primary">
        <div className="brand">
          <div className="brand-mark">server-monitor</div>
          <div className="brand-sub">signal room</div>
        </div>
        <ul className="nav-links">
          <li>
            <NavLink className="nav-link" to="/admin" end onClick={() => setNavOpen(false)}>
              Fleet
            </NavLink>
          </li>
          <li>
            <NavLink className="nav-link" to="/admin/enroll" onClick={() => setNavOpen(false)}>
              Add server
            </NavLink>
          </li>
          <li>
            <NavLink className="nav-link" to="/admin/settings" onClick={() => setNavOpen(false)}>
              Settings
            </NavLink>
          </li>
        </ul>
        <div className="nav-footer">
          <button type="button" className="btn btn-ghost" onClick={toggleTheme}>
            Theme: {theme}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => void onLogout()}>
            Log out
          </button>
        </div>
      </aside>

      <header className="app-header">
        <div className="header-row">
          <div className="header-left">
            <button
              type="button"
              className="btn btn-sm mobile-nav-toggle"
              aria-expanded={navOpen}
              aria-controls="mobile-drawer"
              onClick={() => setNavOpen((v) => !v)}
            >
              Menu
            </button>
            <div className="header-title">Operator console</div>
            <span className="badge" title={expiresAt ? `Session expires ${expiresAt}` : 'Session'}>
              session live
            </span>
          </div>
          <div className="header-actions">
            <span className="muted tabular">
              {agentsQuery.isFetching ? 'sync…' : `${agents.length} agents`}
            </span>
            <button type="button" className="btn btn-sm" onClick={toggleTheme} aria-label="Toggle theme">
              {theme === 'light' ? 'Dark' : 'Light'}
            </button>
          </div>
        </div>
        <SignalRail agents={agents} />
      </header>

      <main className="app-main">
        <Outlet context={{ agents, agentsQuery }} />
      </main>

      <nav className="bottom-nav" aria-label="Mobile">
        <NavLink to="/admin" end>
          Fleet
        </NavLink>
        <NavLink to="/admin/enroll">Add</NavLink>
        <NavLink to="/admin/settings">More</NavLink>
      </nav>
    </div>
  )
}
