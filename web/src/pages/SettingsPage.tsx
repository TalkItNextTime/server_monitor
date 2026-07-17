import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../hooks/useAuth'
import { useTheme } from '../theme/theme'
import { BRAND_COLORS } from '../theme/siteTheme'
import { api } from '../api/client'
import { isAPIError } from '../api/errors'
import type { SiteSettings } from '../api/types'
import { formatDateTime } from '../lib/format'

const THEME_COLOR_KEYS = ['blue', 'violet', 'green', 'amber', 'red', 'cyan', 'pink'] as const

const PANEL_STYLES: { value: SiteSettings['panel_style']; label: string }[] = [
  { value: 'solid', label: '实心' },
  { value: 'frosted', label: '磨砂' },
  { value: 'transparent', label: '透明' },
]

const BG_TYPES: { value: SiteSettings['bg_type']; label: string }[] = [
  { value: 'none', label: '无' },
  { value: 'image', label: '图片' },
  { value: 'video', label: '视频' },
]

const CARD_STYLES: { value: SiteSettings['default_card_style']; label: string }[] = [
  { value: 'ring', label: '圆环' },
  { value: 'compact', label: '紧凑' },
  { value: 'bars', label: '条形' },
]

function sameSettings(a: SiteSettings, b: SiteSettings): boolean {
  return (
    a.public_page_enabled === b.public_page_enabled &&
    a.theme_color === b.theme_color &&
    a.panel_style === b.panel_style &&
    a.bg_type === b.bg_type &&
    a.bg_url === b.bg_url &&
    a.default_card_style === b.default_card_style
  )
}

export function SettingsPage() {
  const { expiresAt, logout } = useAuth()
  const { theme, setTheme } = useTheme()
  const qc = useQueryClient()

  const settingsQuery = useQuery({
    queryKey: ['site-settings'],
    queryFn: ({ signal }) => api.getSiteSettings(signal),
  })

  const [draft, setDraft] = useState<SiteSettings | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (settingsQuery.data) {
      setDraft(settingsQuery.data)
    }
  }, [settingsQuery.data])

  const saveMut = useMutation({
    mutationFn: (body: SiteSettings) => api.putSiteSettings(body),
    onSuccess: async () => {
      setSaveError(null)
      setSaved(true)
      await qc.invalidateQueries({ queryKey: ['site-settings'] })
    },
    onError: (err) => {
      setSaved(false)
      if (isAPIError(err)) {
        if (err.isForbidden) setSaveError('CSRF 校验失败，请刷新后重试。')
        else setSaveError(err.message)
      } else {
        setSaveError('保存失败。')
      }
    },
  })

  function patch(next: Partial<SiteSettings>) {
    setSaved(false)
    setDraft((d) => (d ? { ...d, ...next } : d))
  }

  const dirty = Boolean(draft && settingsQuery.data && !sameSettings(draft, settingsQuery.data))

  // Shared load/error gate so both panels react to the same query state and
  // never render "加载中…" perpetually on an error.
  const loadError = settingsQuery.isError ? settingsQuery.error.message : null
  const loading = !draft && !settingsQuery.isError

  return (
    <div className="page">
      <div className="panel" style={{ maxWidth: '36rem' }}>
        <div className="panel-header">
          <div className="panel-title">外观</div>
        </div>
        <div className="panel-body stack">
          {loadError && (
            <div className="alert alert-error" role="alert">
              {loadError}
            </div>
          )}
          {loading ? (
            <p className="muted" style={{ margin: 0 }}>
              加载中…
            </p>
          ) : !draft ? null : (
            <>
              <div>
                <div className="metric-label" id="theme-color-label">
                  主题色
                </div>
                <div
                  className="row"
                  role="group"
                  aria-labelledby="theme-color-label"
                  style={{ marginTop: '0.4rem', flexWrap: 'wrap', gap: '0.5rem' }}
                >
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-pressed={draft.theme_color === ''}
                    onClick={() => patch({ theme_color: '' })}
                  >
                    默认
                  </button>
                  {THEME_COLOR_KEYS.map((key) => {
                    const selected = draft.theme_color === key
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={selected}
                        aria-label={key}
                        onClick={() => patch({ theme_color: key })}
                        style={{
                          width: '1.9rem',
                          height: '1.9rem',
                          borderRadius: '999px',
                          background: BRAND_COLORS[key].base,
                          border: '2px solid',
                          borderColor: selected ? BRAND_COLORS[key].strong : 'transparent',
                          outline: selected ? '2px solid var(--brand, #14b8a6)' : 'none',
                          outlineOffset: '2px',
                          cursor: 'pointer',
                        }}
                      />
                    )
                  })}
                </div>
              </div>

              <div>
                <div className="metric-label" id="panel-style-label">
                  面板样式
                </div>
                <div
                  className="segmented"
                  role="group"
                  aria-labelledby="panel-style-label"
                  style={{ marginTop: '0.4rem' }}
                >
                  {PANEL_STYLES.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={draft.panel_style === opt.value}
                      onClick={() => patch({ panel_style: opt.value })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="metric-label" id="bg-type-label">
                  背景类型
                </div>
                <div
                  className="segmented"
                  role="group"
                  aria-labelledby="bg-type-label"
                  style={{ marginTop: '0.4rem' }}
                >
                  {BG_TYPES.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={draft.bg_type === opt.value}
                      onClick={() => patch({ bg_type: opt.value })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {draft.bg_type !== 'none' && (
                <div className="field">
                  <label htmlFor="bg-url">背景地址</label>
                  <input
                    id="bg-url"
                    type="text"
                    value={draft.bg_url}
                    placeholder="https://example.com/bg.jpg"
                    onChange={(e) => patch({ bg_url: e.target.value })}
                  />
                  <p className="muted" style={{ margin: '0.35rem 0 0', fontSize: '0.85rem' }}>
                    需 https 链接。
                  </p>
                </div>
              )}

              <div>
                <div className="metric-label" id="card-style-label">
                  默认卡片样式
                </div>
                <div
                  className="segmented"
                  role="group"
                  aria-labelledby="card-style-label"
                  style={{ marginTop: '0.4rem' }}
                >
                  {CARD_STYLES.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={draft.default_card_style === opt.value}
                      onClick={() => patch({ default_card_style: opt.value })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {saveError && (
                <div className="alert alert-error" role="alert">
                  {saveError}
                </div>
              )}
              <div className="row">
                <button
                  type="button"
                  className="btn"
                  disabled={saveMut.isPending || !dirty}
                  onClick={() => {
                    if (draft) saveMut.mutate(draft)
                  }}
                >
                  {saveMut.isPending ? '保存中…' : '保存'}
                </button>
                {saved && !dirty && (
                  <span className="muted" role="status" style={{ fontSize: '0.85rem' }}>
                    已保存
                  </span>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      <div className="panel" style={{ maxWidth: '36rem' }}>
        <div className="panel-header">
          <div className="panel-title">公开展示页</div>
        </div>
        <div className="panel-body stack">
          {loadError && (
            <div className="alert alert-error" role="alert">
              {loadError}
            </div>
          )}
          {loading ? (
            <p className="muted" style={{ margin: 0 }}>
              加载中…
            </p>
          ) : !draft ? null : (
            <div className="field">
              <label
                htmlFor="public-page-enabled"
                className="row"
                style={{ gap: '0.5rem', cursor: 'pointer' }}
              >
                <input
                  id="public-page-enabled"
                  type="checkbox"
                  checked={draft.public_page_enabled}
                  onChange={(e) => patch({ public_page_enabled: e.target.checked })}
                />
                <span>启用公开展示页</span>
              </label>
              <p className="muted" style={{ margin: '0.35rem 0 0', fontSize: '0.85rem' }}>
                关闭后公开页返回 404。
              </p>
            </div>
          )}
        </div>
      </div>

      <div className="panel" style={{ maxWidth: '36rem' }}>
        <div className="panel-header">
          <div className="panel-title">Settings / About</div>
        </div>
        <div className="panel-body stack">
          <div>
            <div className="metric-label">Product</div>
            <div>server-monitor operator console</div>
          </div>
          <div>
            <div className="metric-label">Theme</div>
            <div className="row" style={{ marginTop: '0.35rem' }}>
              <button
                type="button"
                className="btn btn-sm"
                aria-pressed={theme === 'light'}
                onClick={() => setTheme('light')}
              >
                Light
              </button>
              <button
                type="button"
                className="btn btn-sm"
                aria-pressed={theme === 'dark'}
                onClick={() => setTheme('dark')}
              >
                Dark
              </button>
            </div>
            <p className="muted" style={{ margin: '0.4rem 0 0', fontSize: '0.85rem' }}>
              Selected theme only — not automatic inversion of system preference.
            </p>
          </div>
          <div>
            <div className="metric-label">Session expiry</div>
            <div className="mono">{formatDateTime(expiresAt)}</div>
          </div>
          <div>
            <div className="metric-label">Scope</div>
            <p className="muted" style={{ margin: '0.25rem 0 0' }}>
              Alerts UI is not implemented in this build. Manage agents, enrollment tokens, and
              metric history only.
            </p>
          </div>
          <button
            type="button"
            className="btn"
            onClick={() => {
              void logout().then(() => {
                window.location.assign('/admin/login')
              })
            }}
          >
            Log out
          </button>
        </div>
      </div>
    </div>
  )
}
