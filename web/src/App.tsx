import { Navigate, Outlet, Route, Routes } from 'react-router-dom'
import { AppShell } from './components/AppShell'
import { useAuth } from './hooks/useAuth'
import { LoginPage } from './pages/LoginPage'
import { FleetPage } from './pages/FleetPage'
import { AgentDetailPage } from './pages/AgentDetailPage'
import { EnrollPage } from './pages/EnrollPage'
import { SettingsPage } from './pages/SettingsPage'
import { PublicLayout } from './pages/public/PublicLayout'
import { PublicOverviewPage } from './pages/public/PublicOverviewPage'
import { PublicNodeDetailPage } from './pages/public/PublicNodeDetailPage'

function RequireAuth() {
  const { authenticated, loading } = useAuth()
  if (loading) {
    return (
      <div className="login-page" aria-busy="true">
        <div className="skeleton" style={{ width: '16rem', height: '2rem' }} />
      </div>
    )
  }
  if (!authenticated) {
    return <Navigate to="/admin/login" replace />
  }
  return <Outlet />
}

export default function App() {
  return (
    <Routes>
      <Route element={<PublicLayout />}>
        <Route index element={<PublicOverviewPage />} />
        <Route path="nodes/:pid" element={<PublicNodeDetailPage />} />
      </Route>
      <Route path="/admin/login" element={<LoginPage />} />
      <Route path="/login" element={<Navigate to="/admin/login" replace />} />
      <Route path="/admin" element={<RequireAuth />}>
        <Route element={<AppShell />}>
          <Route index element={<FleetPage />} />
          <Route path="agents/:id" element={<AgentDetailPage />} />
          <Route path="enroll" element={<EnrollPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
