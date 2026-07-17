// 3-state card-style toggle for the public node grid. Persists the visitor's
// choice in localStorage; falls back to the admin-configured site default.
import { useCallback, useEffect, useState } from 'react'
import { useSiteTheme } from '../theme/siteTheme'
import type { CardStyle } from './NodeCard'

const STORAGE_KEY = 'sm-card-style'
const STYLES: CardStyle[] = ['ring', 'compact', 'bars']

function isCardStyle(v: unknown): v is CardStyle {
  return typeof v === 'string' && (STYLES as string[]).includes(v)
}

function storedStyle(): CardStyle | null {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    if (isCardStyle(stored)) return stored
  } catch {
    // storage unavailable
  }
  return null
}

export function useCardStyle(): [CardStyle, (s: CardStyle) => void] {
  const { theme } = useSiteTheme()
  const [style, setStyle] = useState<CardStyle>(() => {
    const stored = storedStyle()
    if (stored) return stored
    if (theme && isCardStyle(theme.default_card_style)) return theme.default_card_style
    return 'ring'
  })

  // The site theme loads asynchronously and may arrive after this hook mounts.
  // Adopt the admin default for first-time visitors (no stored choice); a
  // visitor's own stored/explicit choice always wins.
  useEffect(() => {
    if (storedStyle()) return
    if (theme && isCardStyle(theme.default_card_style)) {
      setStyle(theme.default_card_style)
    }
  }, [theme])

  const set = useCallback((s: CardStyle) => {
    setStyle(s)
    try {
      window.localStorage.setItem(STORAGE_KEY, s)
    } catch {
      // ignore storage failures; in-memory state still updates
    }
  }, [])

  return [style, set]
}

const labels: Record<CardStyle, string> = {
  ring: '圆环',
  compact: '紧凑',
  bars: '直条',
}

const titles: Record<CardStyle, string> = {
  ring: '圆环仪表卡',
  compact: '紧凑行',
  bars: '直条明细卡',
}

export function CardStyleToggle({
  value,
  onChange,
}: {
  value: CardStyle
  onChange: (s: CardStyle) => void
}) {
  return (
    <div className="row card-style-toggle" role="group" aria-label="卡片样式">
      {STYLES.map((s) => (
        <button
          key={s}
          type="button"
          className="btn btn-sm"
          aria-pressed={value === s}
          title={titles[s]}
          onClick={() => onChange(s)}
        >
          {labels[s]}
        </button>
      ))}
    </div>
  )
}
