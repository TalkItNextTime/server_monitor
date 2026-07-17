import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { SettingsPage } from './SettingsPage'

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({
    initialized: true,
    authenticated: true,
    expiresAt: '2026-07-16T12:00:00Z',
    loading: false,
    refresh: async () => {},
    login: async () => {},
    logout: async () => {},
  }),
}))

vi.mock('../theme/theme', () => ({
  useTheme: () => ({ theme: 'light', setTheme: () => {}, toggleTheme: () => {} }),
}))

function renderSettings() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/admin/settings']}>
        <SettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const baseSettings = {
  public_page_enabled: true,
  theme_color: '',
  panel_style: 'solid',
  bg_type: 'none',
  bg_url: '',
  default_card_style: 'ring',
}

describe('SettingsPage appearance + public toggle', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    document.cookie = 'sm_csrf=csrf; path=/'
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders appearance panel, saves edited settings with CSRF, and shows public toggle', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/site-settings') && (!init?.method || init.method === 'GET')) {
        return json(baseSettings)
      }
      if (url.includes('/site-settings') && init?.method === 'PUT') {
        return json({ status: 'ok' })
      }
      return json({ error: 'unexpected', message: url }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderSettings()

    // Appearance panel renders (title is static)
    expect(screen.getByText('外观')).toBeInTheDocument()
    // Public display toggle is present (renders once the draft loads)
    expect(await screen.findByLabelText(/启用公开展示页/)).toBeInTheDocument()

    // Edit a field: pick the "violet" theme swatch
    await user.click(await screen.findByRole('button', { name: 'violet' }))

    const save = screen.getByRole('button', { name: '保存' })
    await waitFor(() => expect(save).not.toBeDisabled())
    await user.click(save)

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([u, i]) =>
          String(u).includes('/site-settings') &&
          (i as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
    })

    const put = fetchMock.mock.calls.find(
      ([u, i]) =>
        String(u).includes('/site-settings') &&
        (i as RequestInit | undefined)?.method === 'PUT',
    )
    const putInit = put?.[1] as RequestInit
    expect((putInit.headers as Record<string, string>)['X-CSRF-Token']).toBe('csrf')
    const body = JSON.parse(String(putInit.body)) as { theme_color: string }
    expect(body.theme_color).toBe('violet')
  })

  it('saves the public_page_enabled toggle', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/site-settings') && (!init?.method || init.method === 'GET')) {
        return json(baseSettings)
      }
      if (url.includes('/site-settings') && init?.method === 'PUT') {
        return json({ status: 'ok' })
      }
      return json({ error: 'unexpected', message: url }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderSettings()

    const toggle = (await screen.findByLabelText(/启用公开展示页/)) as HTMLInputElement
    expect(toggle.checked).toBe(true)
    await user.click(toggle)

    const save = screen.getByRole('button', { name: '保存' })
    await waitFor(() => expect(save).not.toBeDisabled())
    await user.click(save)

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([u, i]) =>
          String(u).includes('/site-settings') &&
          (i as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
    })

    const put = fetchMock.mock.calls.find(
      ([u, i]) =>
        String(u).includes('/site-settings') &&
        (i as RequestInit | undefined)?.method === 'PUT',
    )
    const putInit = put?.[1] as RequestInit
    const body = JSON.parse(String(putInit.body)) as {
      public_page_enabled: boolean
    }
    expect(body.public_page_enabled).toBe(false)
  })

  it('surfaces a load error instead of a perpetual loading state', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo) => {
      const url = String(input)
      if (url.includes('/site-settings')) {
        return json({ error: 'boom', message: '加载失败' }, 500)
      }
      return json({ error: 'unexpected', message: url }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderSettings()

    expect(await screen.findAllByText('加载失败')).toHaveLength(2)
    expect(screen.queryByText('加载中…')).not.toBeInTheDocument()
  })
})

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}
