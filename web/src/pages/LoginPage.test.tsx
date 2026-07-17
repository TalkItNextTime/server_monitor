import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { LoginPage } from '../pages/LoginPage'
import { AuthProvider } from '../hooks/useAuth'
import { ThemeProvider } from '../theme/theme'

function renderLogin(initial = '/admin/login') {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <ThemeProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={[initial]}>
            <Routes>
              <Route path="/admin/login" element={<LoginPage />} />
              <Route path="/admin" element={<div>fleet-home</div>} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

describe('LoginPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('shows uninitialized CLI guidance and disables submit', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo) => {
        const url = String(input)
        if (url.includes('/auth/status')) {
          return json({ initialized: false })
        }
        if (url.includes('/auth/session')) {
          return json({ authenticated: false })
        }
        return json({ error: 'unexpected' }, 500)
      }),
    )

    renderLogin()
    expect(await screen.findByText(/Admin not initialized/i)).toBeInTheDocument()
    expect(screen.getByText(/init-admin/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /sign in/i })).toBeDisabled()
  })

  it('shows generic invalid credentials error', async () => {
    const user = userEvent.setup()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/auth/status')) return json({ initialized: true })
        if (url.includes('/auth/session')) return json({ authenticated: false })
        if (url.includes('/auth/login') && init?.method === 'POST') {
          return json({ error: 'invalid_credentials', message: 'invalid credentials' }, 401)
        }
        return json({ error: 'unexpected' }, 500)
      }),
    )

    renderLogin()
    const password = await screen.findByLabelText(/password/i)
    await user.type(password, 'wrong-password-xx')
    await user.click(screen.getByRole('button', { name: /sign in/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/invalid credentials/i)
  })

  it('redirects home after successful login', async () => {
    const user = userEvent.setup()
    let authed = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/auth/status')) return json({ initialized: true })
        if (url.includes('/auth/session')) {
          return json(authed ? { authenticated: true, expires_at: '2026-07-15T00:00:00Z' } : { authenticated: false })
        }
        if (url.includes('/auth/login') && init?.method === 'POST') {
          authed = true
          document.cookie = 'sm_csrf=tok; path=/'
          return json({ csrf_token: 'tok', expires_at: '2026-07-15T00:00:00Z' })
        }
        return json({ error: 'unexpected' }, 500)
      }),
    )

    renderLogin()
    await user.type(await screen.findByLabelText(/password/i), 'correct-horse-battery-staple')
    await user.click(screen.getByRole('button', { name: /sign in/i }))
    await waitFor(() => {
      expect(screen.getByText('fleet-home')).toBeInTheDocument()
    })
  })
})

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}
