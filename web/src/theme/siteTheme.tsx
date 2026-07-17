// SITE theme layer (admin-configured, from /public/v1/theme).
// Sibling of the PERSONAL light/dark layer in theme.tsx — independent, never modifies it.
// Status colors (--status-*) are deliberately NEVER touched: semantics stay fixed.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { getPublicTheme } from '../api/publicClient'
import type { PublicTheme } from '../api/publicTypes'

// Presentational only (e.g. settings-UI color swatches). The effective brand
// variables come from styles/siteTheme.css [data-brand] blocks, which define
// per-mode pairs (dark mode uses lighter shades for legibility).
export const BRAND_COLORS: Record<string, { base: string; strong: string }> = {
  blue: { base: '#3b82f6', strong: '#2563eb' },
  violet: { base: '#8b5cf6', strong: '#7c3aed' },
  green: { base: '#10b981', strong: '#059669' },
  amber: { base: '#f59e0b', strong: '#d97706' },
  red: { base: '#ef4444', strong: '#dc2626' },
  cyan: { base: '#06b6d4', strong: '#0891b2' },
  pink: { base: '#ec4899', strong: '#db2777' },
}

type SiteThemeContextValue = {
  theme: PublicTheme | null
  loading: boolean
  reload: () => Promise<void>
}

const SiteThemeContext = createContext<SiteThemeContextValue | null>(null)

/** Apply the site theme to the document root. Idempotent; safe to re-run. */
export function applySiteTheme(theme: PublicTheme) {
  const root = document.documentElement
  // Brand via data attribute: siteTheme.css maps each known color to per-mode
  // variable pairs (so dark mode gets lighter, legible shades). Unknown or
  // empty color keeps the stylesheet defaults (teal).
  if (BRAND_COLORS[theme.theme_color]) {
    root.setAttribute('data-brand', theme.theme_color)
  } else {
    root.removeAttribute('data-brand')
  }
  root.setAttribute('data-panel', theme.panel_style)
  root.setAttribute('data-bg', theme.bg_type)
}

export function SiteThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<PublicTheme | null>(null)
  const [loading, setLoading] = useState(true)

  const reload = useCallback(async () => {
    setLoading(true)
    try {
      const t = await getPublicTheme()
      setTheme(t)
      applySiteTheme(t)
    } catch {
      // Server down or route absent: leave stylesheet defaults untouched.
      setTheme(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const value = useMemo(() => ({ theme, loading, reload }), [theme, loading, reload])

  return <SiteThemeContext.Provider value={value}>{children}</SiteThemeContext.Provider>
}

export function useSiteTheme() {
  const ctx = useContext(SiteThemeContext)
  if (!ctx) throw new Error('useSiteTheme requires SiteThemeProvider')
  return ctx
}
