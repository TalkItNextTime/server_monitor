import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { SiteThemeProvider, useSiteTheme } from './siteTheme'
import { AppBackground } from '../components/AppBackground'
import type { PublicTheme } from '../api/publicTypes'

vi.mock('../api/publicClient', () => ({
  getPublicTheme: vi.fn(),
}))

import { getPublicTheme } from '../api/publicClient'
const mockGetPublicTheme = vi.mocked(getPublicTheme)

function makeTheme(overrides: Partial<PublicTheme> = {}): PublicTheme {
  return {
    theme_color: 'green',
    panel_style: 'frosted',
    bg_type: 'image',
    bg_url: 'https://example.com/bg.jpg',
    default_card_style: 'ring',
    public_page_enabled: true,
    ...overrides,
  }
}

function Probe() {
  const { theme, loading } = useSiteTheme()
  return (
    <div data-testid="probe">
      {loading ? 'loading' : theme ? `color:${theme.theme_color}` : 'no-theme'}
    </div>
  )
}

function resetRoot() {
  const root = document.documentElement
  root.removeAttribute('data-panel')
  root.removeAttribute('data-bg')
  root.removeAttribute('data-brand')
  root.removeAttribute('style')
}

describe('SiteThemeProvider', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    resetRoot()
  })
  afterEach(() => resetRoot())

  it('applies data-brand and data attributes for a known theme', async () => {
    mockGetPublicTheme.mockResolvedValue(makeTheme())
    render(
      <SiteThemeProvider>
        <Probe />
      </SiteThemeProvider>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('probe')).toHaveTextContent('color:green')
    })
    const root = document.documentElement
    expect(root.getAttribute('data-brand')).toBe('green')
    expect(root.getAttribute('data-panel')).toBe('frosted')
    expect(root.getAttribute('data-bg')).toBe('image')
    // Brand vars live in CSS [data-brand] blocks, never inline styles.
    expect(root.style.getPropertyValue('--brand')).toBe('')
    expect(root.style.getPropertyValue('--signal')).toBe('')
  })

  it('leaves defaults untouched when the fetch fails', async () => {
    mockGetPublicTheme.mockRejectedValue(new Error('server down'))
    render(
      <SiteThemeProvider>
        <Probe />
      </SiteThemeProvider>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('probe')).toHaveTextContent('no-theme')
    })
    const root = document.documentElement
    expect(root.hasAttribute('data-panel')).toBe(false)
    expect(root.hasAttribute('data-bg')).toBe(false)
    expect(root.hasAttribute('data-brand')).toBe(false)
    expect(root.style.getPropertyValue('--brand')).toBe('')
    expect(root.style.getPropertyValue('--signal')).toBe('')
  })

  it('ignores an unknown theme_color (no data-brand attribute)', async () => {
    mockGetPublicTheme.mockResolvedValue(makeTheme({ theme_color: 'chartreuse' }))
    render(
      <SiteThemeProvider>
        <Probe />
      </SiteThemeProvider>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('probe')).toHaveTextContent('color:chartreuse')
    })
    const root = document.documentElement
    expect(root.hasAttribute('data-brand')).toBe(false)
    expect(root.style.getPropertyValue('--brand')).toBe('')
    expect(root.style.getPropertyValue('--signal')).toBe('')
    // Panel/background attributes still apply.
    expect(root.getAttribute('data-panel')).toBe('frosted')
  })

  it('never touches status colors', async () => {
    mockGetPublicTheme.mockResolvedValue(makeTheme({ theme_color: 'red' }))
    render(
      <SiteThemeProvider>
        <Probe />
      </SiteThemeProvider>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('probe')).toHaveTextContent('color:red')
    })
    const root = document.documentElement
    for (const v of ['--status-good', '--status-warning', '--status-critical', '--status-offline']) {
      expect(root.style.getPropertyValue(v)).toBe('')
    }
  })
})

describe('AppBackground', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    resetRoot()
  })
  afterEach(() => resetRoot())

  function renderBg() {
    return render(
      <SiteThemeProvider>
        <AppBackground />
      </SiteThemeProvider>,
    )
  }

  it('renders a muted looping video for bg_type video', async () => {
    mockGetPublicTheme.mockResolvedValue(
      makeTheme({ bg_type: 'video', bg_url: 'https://example.com/bg.mp4' }),
    )
    const { container } = renderBg()
    await waitFor(() => {
      expect(container.querySelector('video')).not.toBeNull()
    })
    const video = container.querySelector('video')!
    expect(video).toHaveProperty('muted', true)
    expect(video).toHaveProperty('loop', true)
    expect(video).toHaveProperty('autoplay', true)
    expect(video.getAttribute('playsinline')).not.toBeNull()
    expect(container.querySelector('.app-bg-scrim')).not.toBeNull()
  })

  it('renders an image background with scrim for bg_type image', async () => {
    mockGetPublicTheme.mockResolvedValue(makeTheme())
    const { container } = renderBg()
    await waitFor(() => {
      expect(container.querySelector('.app-bg')).not.toBeNull()
    })
    const bg = container.querySelector('.app-bg') as HTMLElement
    expect(bg.style.backgroundImage).toContain('https://example.com/bg.jpg')
    expect(bg.getAttribute('aria-hidden')).toBe('true')
    expect(container.querySelector('.app-bg-scrim')).not.toBeNull()
  })

  it('renders nothing for bg_type none', async () => {
    mockGetPublicTheme.mockResolvedValue(makeTheme({ bg_type: 'none', bg_url: '' }))
    const { container } = renderBg()
    await waitFor(() => {
      expect(document.documentElement.getAttribute('data-bg')).toBe('none')
    })
    expect(container.querySelector('.app-bg')).toBeNull()
  })

  it('renders nothing when the theme fetch fails', async () => {
    mockGetPublicTheme.mockRejectedValue(new Error('down'))
    const { container } = renderBg()
    await waitFor(() => {
      expect(mockGetPublicTheme).toHaveBeenCalled()
    })
    expect(container.querySelector('.app-bg')).toBeNull()
  })
})
