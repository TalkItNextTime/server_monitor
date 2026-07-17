import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import App from './App'
import { AuthProvider } from './hooks/useAuth'
import { ThemeProvider } from './theme/theme'
import { SiteThemeProvider } from './theme/siteTheme'

vi.mock('./api/publicClient', async () => {
  const actual = await vi.importActual<typeof import('./api/publicClient')>('./api/publicClient')
  return {
    ...actual,
    getPublicTheme: vi.fn(async () => ({
      site_title: '状态监控',
      theme_color: 'blue',
      panel_style: 'flat',
      bg_type: 'none',
      public_page_enabled: true,
    })),
    getPublicSummary: vi.fn(async () => ({ online: 1, offline: 0, attention: 0, total: 1 })),
    getPublicNodes: vi.fn(async () => [
      {
        public_id: 'abc',
        alias: 'node-alpha',
        status: 'online',
        region: '',
      },
    ]),
    getPublicNodeDetail: vi.fn(async () => ({
      public_id: 'abc',
      alias: 'node-alpha',
      status: 'online',
      region: '',
      disks: [],
    })),
    getPublicLatency: vi.fn(async () => []),
  }
})

function renderApp(initial: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <ThemeProvider>
        <SiteThemeProvider>
          <AuthProvider>
            <MemoryRouter initialEntries={[initial]}>
              <App />
            </MemoryRouter>
          </AuthProvider>
        </SiteThemeProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

function stubAuthFetch({ authenticated = false } = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo) => {
      const url = String(input)
      if (url.includes('/auth/status')) return json({ initialized: true })
      if (url.includes('/auth/session')) return json({ authenticated })
      return json({ error: 'unexpected' }, 404)
    }),
  )
}

describe('App routing', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    stubAuthFetch()
  })

  it('renders the public overview at / without auth', async () => {
    renderApp('/')
    expect(await screen.findByText('node-alpha')).toBeInTheDocument()
    expect(screen.getByText('状态监控')).toBeInTheDocument()
  })

  it('renders the public node detail at /nodes/:pid without auth', async () => {
    renderApp('/nodes/abc')
    expect(await screen.findByText('node-alpha')).toBeInTheDocument()
    expect(screen.getByText('← 返回')).toBeInTheDocument()
  })

  it('redirects legacy /login to /admin/login', async () => {
    renderApp('/login')
    expect(await screen.findByLabelText(/password/i)).toBeInTheDocument()
    expect(screen.getByText(/operator login/i)).toBeInTheDocument()
  })

  it('redirects unauthenticated /admin to the login page', async () => {
    renderApp('/admin')
    expect(await screen.findByLabelText(/password/i)).toBeInTheDocument()
  })

  it('redirects unknown paths to the public overview', async () => {
    renderApp('/no-such-page')
    expect(await screen.findByText('node-alpha')).toBeInTheDocument()
  })
})

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}
