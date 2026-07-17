// Minimal shell for the public status area: no auth, no admin nav.
import { Link, Outlet } from 'react-router-dom'
import { useSiteTheme } from '../../theme/siteTheme'

export function PublicLayout() {
  const { theme } = useSiteTheme()
  return (
    <div className="public-shell">
      <header className="public-header panel">
        <div className="public-header-inner">
          <Link to="/" className="public-title display">
            状态监控
          </Link>
          <Link to="/admin/login" className="muted public-admin-link">
            管理
          </Link>
        </div>
      </header>
      <main className="public-main">
        {theme && !theme.public_page_enabled ? (
          <div className="empty-state panel" role="status">
            <p className="muted" style={{ margin: 0 }}>
              此页面未开放
            </p>
          </div>
        ) : (
          <Outlet />
        )}
      </main>
    </div>
  )
}
