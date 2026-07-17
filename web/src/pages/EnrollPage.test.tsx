import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { EnrollPage } from './EnrollPage'

function renderEnroll() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <EnrollPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('EnrollPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    document.cookie = 'sm_csrf=csrf; path=/'
  })

  it('shows raw token once after create with enroll snippet', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          token: 'RAW_TOKEN_VALUE_ONCE',
          expires_at: '2026-07-14T13:00:00Z',
          id: 'tok-1',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    renderEnroll()
    await user.click(screen.getByRole('button', { name: /create token/i }))

    expect(await screen.findByTestId('raw-token')).toHaveTextContent('RAW_TOKEN_VALUE_ONCE')
    expect(screen.getByText(/shown once/i)).toBeInTheDocument()
    expect(screen.getByTestId('enroll-snippet')).toHaveTextContent('--token-stdin')
    expect(screen.getByTestId('enroll-snippet')).toHaveTextContent('RAW_TOKEN_VALUE_ONCE')

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect((init.headers as Record<string, string>)['X-CSRF-Token']).toBe('csrf')
  })
})
