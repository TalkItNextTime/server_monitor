import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PublicOverviewPage } from './PublicOverviewPage'
import { PublicApiError } from '../../api/publicClient'
import type { PublicNodeView, PublicSummary } from '../../api/publicTypes'

const mocks = vi.hoisted(() => ({
  getPublicSummary: vi.fn(),
  getPublicNodes: vi.fn(),
}))

vi.mock('../../api/publicClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/publicClient')>()
  return {
    ...actual,
    getPublicSummary: mocks.getPublicSummary,
    getPublicNodes: mocks.getPublicNodes,
  }
})

vi.mock('../../theme/siteTheme', () => ({
  useSiteTheme: () => ({ theme: null, loading: false, reload: vi.fn() }),
}))

function node(partial: Partial<PublicNodeView> & Pick<PublicNodeView, 'public_id' | 'alias'>): PublicNodeView {
  return {
    region: 'US',
    online: true,
    status: 'online',
    cpu_percent: 10,
    mem_percent: 20,
    disk_percent: 30,
    rx_bps: 1000,
    tx_bps: 2000,
    ...partial,
  }
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/']}>
        <PublicOverviewPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('PublicOverviewPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    const summary: PublicSummary = { online: 3, offline: 1, attention: 0, total: 4 }
    mocks.getPublicSummary.mockResolvedValue(summary)
    mocks.getPublicNodes.mockResolvedValue([
      node({ public_id: 'a1', alias: '香港1' }),
      node({ public_id: 'b2', alias: '美国2', online: false, status: 'offline' }),
    ])
  })

  it('renders summary numbers and node cards', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText('香港1')).toBeInTheDocument())
    expect(screen.getByText('美国2')).toBeInTheDocument()
    expect(screen.getByText('在线').nextElementSibling?.textContent).toBe('3')
    expect(screen.getByText('离线').nextElementSibling?.textContent).toBe('1')
    expect(screen.getByText('告警').nextElementSibling?.textContent).toBe('0')
    expect(screen.getByText('总数').nextElementSibling?.textContent).toBe('4')
  })

  it('offline node card is rendered frozen with badge', async () => {
    const { container } = renderPage()
    await waitFor(() => expect(screen.getByText('美国2')).toBeInTheDocument())
    expect(container.querySelector('.node-card--offline')).toBeTruthy()
    expect(screen.getByText(/暂时下线/)).toBeInTheDocument()
  })

  it('toggle switches between grid and compact list', async () => {
    const user = userEvent.setup()
    const { container } = renderPage()
    await waitFor(() => expect(screen.getByText('香港1')).toBeInTheDocument())
    expect(container.querySelector('.public-node-grid')).toBeTruthy()
    expect(container.querySelector('.node-card--ring')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '紧凑' }))
    expect(container.querySelector('.public-node-list')).toBeTruthy()
    expect(container.querySelector('.node-card--compact')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '直条' }))
    expect(container.querySelector('.public-node-grid')).toBeTruthy()
    expect(container.querySelector('.node-card--bars')).toBeTruthy()
  })

  it('renders 此页面未开放 when the public API answers 404', async () => {
    mocks.getPublicSummary.mockRejectedValue(new PublicApiError(404, 'not_found', 'not found'))
    mocks.getPublicNodes.mockRejectedValue(new PublicApiError(404, 'not_found', 'not found'))
    renderPage()
    await waitFor(() => expect(screen.getByText('此页面未开放')).toBeInTheDocument())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('renders generic error for non-404 failures', async () => {
    mocks.getPublicNodes.mockRejectedValue(new PublicApiError(500, 'internal', 'boom'))
    renderPage()
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())
    expect(screen.getByRole('alert').textContent).toContain('boom')
  })

  it('renders empty state when no nodes are public', async () => {
    mocks.getPublicNodes.mockResolvedValue([])
    renderPage()
    await waitFor(() => expect(screen.getByText('暂无公开节点')).toBeInTheDocument())
  })
})
