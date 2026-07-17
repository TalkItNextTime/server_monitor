import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider, type UseQueryResult } from '@tanstack/react-query'
import { FleetPage } from './FleetPage'
import type { AgentView } from '../api/types'

function agent(partial: Partial<AgentView> & Pick<AgentView, 'id' | 'hostname'>): AgentView {
  return {
    os: 'linux',
    arch: 'amd64',
    agent_version: '1.0.0',
    status: 'active',
    created_at: '2026-07-14T00:00:00Z',
    last_seen_at: '2026-07-14T12:00:00Z',
    online: true,
    latest: {
      timestamp: '2026-07-14T12:00:00Z',
      cpu_usage_percent: 10,
      memory: { usage_percent: 20 },
      max_disk_usage_percent: 30,
      network: { rx_bytes_per_second: 1024, tx_bytes_per_second: 2048 },
      traffic: { rx_bytes: 1000, tx_bytes: 2000, cycle_key: 'c' },
    },
    ...partial,
  }
}

function renderFleetWithContext(agents: AgentView[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const agentsQuery = {
    data: { agents },
    isLoading: false,
    isError: false,
    isFetching: false,
    error: null,
  } as unknown as UseQueryResult<{ agents: AgentView[] }, Error>

  function Parent() {
    return <Outlet context={{ agents, agentsQuery }} />
  }

  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/admin']}>
        <Routes>
          <Route element={<Parent />}>
            <Route path="/admin" element={<FleetPage />} />
            <Route path="/admin/enroll" element={<div>enroll-page</div>} />
            <Route path="/admin/agents/:id" element={<div>detail</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('FleetPage', () => {
  it('shows empty state guiding enrollment', () => {
    renderFleetWithContext([])
    expect(screen.getByText(/No agents enrolled/i)).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: /Create enrollment token/i }).length).toBeGreaterThan(0)
  })

  it('filters by search and status', async () => {
    const user = userEvent.setup()
    renderFleetWithContext([
      agent({ id: '1', hostname: 'alpha', online: true }),
      agent({
        id: '2',
        hostname: 'bravo',
        online: false,
        last_seen_at: '2026-07-14T10:00:00Z',
      }),
      agent({
        id: '3',
        hostname: 'charlie-hot',
        online: true,
        latest: {
          timestamp: '2026-07-14T12:00:00Z',
          cpu_usage_percent: 95,
          memory: { usage_percent: 20 },
          max_disk_usage_percent: 10,
          network: { rx_bytes_per_second: 1, tx_bytes_per_second: 1 },
        },
      }),
    ])

    expect(screen.getByText('alpha')).toBeInTheDocument()
    expect(screen.getByText('bravo')).toBeInTheDocument()
    expect(screen.getByText('charlie-hot')).toBeInTheDocument()

    await user.type(screen.getByLabelText(/search agents/i), 'char')
    expect(screen.queryByText('alpha')).not.toBeInTheDocument()
    expect(screen.getByText('charlie-hot')).toBeInTheDocument()

    await user.clear(screen.getByLabelText(/search agents/i))
    await user.selectOptions(screen.getByLabelText(/status filter/i), 'offline')
    expect(screen.getByText('bravo')).toBeInTheDocument()
    expect(screen.queryByText('alpha')).not.toBeInTheDocument()
  })

  it('renders online and offline status labels not color-only', () => {
    renderFleetWithContext([
      agent({ id: '1', hostname: 'up-host', online: true }),
      agent({ id: '2', hostname: 'down-host', online: false }),
    ])
    expect(screen.getAllByText('Online').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Offline').length).toBeGreaterThan(0)
  })
})
