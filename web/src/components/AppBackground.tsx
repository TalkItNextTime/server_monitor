// Fixed full-viewport site background (image or muted looping video) with a
// readability scrim. Renders nothing when no background is configured.
import { useSiteTheme } from '../theme/siteTheme'

export function AppBackground() {
  const { theme } = useSiteTheme()
  if (!theme || theme.bg_type === 'none' || !theme.bg_url) return null

  if (theme.bg_type === 'video') {
    return (
      <div className="app-bg" aria-hidden="true">
        <video src={theme.bg_url} autoPlay muted loop playsInline />
        <div className="app-bg-scrim" />
      </div>
    )
  }

  return (
    <div
      className="app-bg"
      aria-hidden="true"
      style={{ backgroundImage: `url(${theme.bg_url})` }}
    >
      <div className="app-bg-scrim" />
    </div>
  )
}
