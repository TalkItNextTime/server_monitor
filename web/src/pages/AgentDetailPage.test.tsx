import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AgentDetailPage } from './AgentDetailPage'

function renderDetail() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/admin/agents/agent-1']}>
        <Routes>
          <Route path="/admin/agents/:id" element={<AgentDetailPage />} />
          <Route path="/admin" element={<div>fleet-after-revoke</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('AgentDetailPage revoke + charts table', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    document.cookie = 'sm_csrf=csrf; path=/'
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('requires hostname confirmation then revokes', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/metrics')) {
        return json({
          agent_id: 'agent-1',
          from: 't0',
          to: 't1',
          step_seconds: 15,
          points: [
            {
              ts: '2026-07-14T12:00:00Z',
              cpu_usage_percent: 11,
              memory_usage_percent: 22,
              rx_bytes_per_second: 100,
              tx_bytes_per_second: 200,
            },
          ],
          omitted_malformed: 0,
        })
      }
      if (url.endsWith('/agents/agent-1') && (!init?.method || init.method === 'GET')) {
        return json({
          id: 'agent-1',
          hostname: 'edge-01',
          os: 'linux',
          arch: 'amd64',
          agent_version: '1.0.0',
          status: 'active',
          created_at: '2026-07-14T00:00:00Z',
          last_seen_at: '2026-07-14T12:00:00Z',
          online: true,
          latest: {
            timestamp: '2026-07-14T12:00:00Z',
            cpu_usage_percent: 11,
            memory: { usage_percent: 22 },
            disks: [{ mount: '/', usage_percent: 40, total_bytes: 100, used_bytes: 40 }],
            nics: [{ name: 'eth0', rx_bytes_per_second: 1, tx_bytes_per_second: 2 }],
            network: { rx_bytes_per_second: 1, tx_bytes_per_second: 2 },
            traffic: { rx_bytes: 9, tx_bytes: 8, cycle_key: 'c' },
          },
        })
      }
      if (url.includes('/revoke') && init?.method === 'POST') {
        return json({ status: 'revoked', id: 'agent-1' })
      }
      return json({ error: 'unexpected', message: url }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)

    renderDetail()
    expect(await screen.findByText('edge-01')).toBeInTheDocument()

    // table toggle for chart accessibility
    const tableButtons = await screen.findAllByRole('button', { name: 'Table' })
    await user.click(tableButtons[0])
    expect(await screen.findByRole('columnheader', { name: /CPU/i })).toBeInTheDocument()
    expect(screen.getAllByText('11.0%').length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: /revoke agent/i }))
    const confirm = await screen.findByLabelText(/hostname confirmation/i)
    await user.type(confirm, 'wrong')
    expect(screen.getByRole('button', { name: /confirm revoke/i })).toBeDisabled()
    await user.clear(confirm)
    await user.type(confirm, 'edge-01')
    await user.click(screen.getByRole('button', { name: /confirm revoke/i }))

    await waitFor(() => {
      expect(screen.getByText('fleet-after-revoke')).toBeInTheDocument()
    })

    const revokeCall = fetchMock.mock.calls.find(([u, init]) =>
      String(u).includes('/revoke') && (init as RequestInit | undefined)?.method === 'POST',
    )
    expect(revokeCall).toBeTruthy()
    expect(((revokeCall?.[1] as RequestInit).headers as Record<string, string>)['X-CSRF-Token']).toBe(
      'csrf',
    )
  })
})

const agentBody = {
  id: 'agent-1',
  hostname: 'edge-01',
  os: 'linux',
  arch: 'amd64',
  agent_version: '1.0.0',
  status: 'active',
  created_at: '2026-07-14T00:00:00Z',
  last_seen_at: '2026-07-14T12:00:00Z',
  online: true,
  latest: {
    timestamp: '2026-07-14T12:00:00Z',
    cpu_usage_percent: 11,
    memory: { usage_percent: 22 },
    network: { rx_bytes_per_second: 1, tx_bytes_per_second: 2 },
    traffic: { rx_bytes: 9, tx_bytes: 8, cycle_key: 'c' },
  },
}

const profileBody = {
  agent_id: 'agent-1',
  public_id: 'pub-1',
  alias: '美国1',
  region_code: 'US',
  public_enabled: true,
  traffic_limit_bytes: 0,
  traffic_meter: 'total',
  sort_weight: 5,
}

describe('AgentDetailPage public display config', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    document.cookie = 'sm_csrf=csrf; path=/'
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function makeMock(overrides?: {
    targets?: { id: string; label: string; address: string; enabled: boolean }[]
  }) {
    const targets = overrides?.targets ?? [
      { id: 't1', label: 'cf', address: '1.1.1.1:443', enabled: true },
    ]
    return vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.includes('/metrics')) {
        return json({
          agent_id: 'agent-1',
          from: 't0',
          to: 't1',
          step_seconds: 15,
          points: [],
          omitted_malformed: 0,
        })
      }
      if (url.includes('/profile') && method === 'GET') {
        return json(profileBody)
      }
      if (url.includes('/profile') && method === 'PUT') {
        return json({ status: 'ok' })
      }
      if (url.includes('/probe-targets') && method === 'GET') {
        return json({ targets })
      }
      if (url.includes('/probe-targets') && method === 'POST') {
        return json({ id: 't2', label: '', address: '8.8.8.8:53', enabled: true })
      }
      if (url.includes('/probe-targets/') && method === 'DELETE') {
        return json({ status: 'deleted' })
      }
      if (url.endsWith('/agents/agent-1') && method === 'GET') {
        return json(agentBody)
      }
      return json({ error: 'unexpected', message: url }, 500)
    })
  }

  it('loads profile values and saves edited alias with CSRF', async () => {
    const user = userEvent.setup()
    const fetchMock = makeMock()
    vi.stubGlobal('fetch', fetchMock)

    renderDetail()

    const alias = (await screen.findByLabelText('别名')) as HTMLInputElement
    await waitFor(() => expect(alias.value).toBe('美国1'))

    await user.clear(alias)
    await user.type(alias, '日本7')
    await user.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([u, i]) =>
          String(u).includes('/profile') &&
          (i as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
    })

    const put = fetchMock.mock.calls.find(
      ([u, i]) =>
        String(u).includes('/profile') && (i as RequestInit | undefined)?.method === 'PUT',
    )
    const putInit = put?.[1] as RequestInit
    expect((putInit.headers as Record<string, string>)['X-CSRF-Token']).toBe('csrf')
    const body = JSON.parse(String(putInit.body)) as { alias: string }
    expect(body.alias).toBe('日本7')
  })

  it('renders probe targets and adds a new one', async () => {
    const user = userEvent.setup()
    const fetchMock = makeMock()
    vi.stubGlobal('fetch', fetchMock)

    renderDetail()

    expect(await screen.findByText('1.1.1.1:443')).toBeInTheDocument()

    await user.type(screen.getByLabelText('地址'), '8.8.8.8:53')
    await user.click(screen.getByRole('button', { name: '添加' }))

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([u, i]) =>
          String(u).includes('/probe-targets') &&
          (i as RequestInit | undefined)?.method === 'POST',
      )
      expect(post).toBeTruthy()
    })

    const post = fetchMock.mock.calls.find(
      ([u, i]) =>
        String(u).includes('/probe-targets') &&
        (i as RequestInit | undefined)?.method === 'POST',
    )
    const postInit = post?.[1] as RequestInit
    expect((postInit.headers as Record<string, string>)['X-CSRF-Token']).toBe('csrf')
    const postBody = JSON.parse(String(postInit.body)) as { address: string }
    expect(postBody.address).toBe('8.8.8.8:53')
  })

  it('deletes a probe target', async () => {
    const user = userEvent.setup()
    const fetchMock = makeMock()
    vi.stubGlobal('fetch', fetchMock)

    renderDetail()

    await user.click(await screen.findByRole('button', { name: '删除' }))

    await waitFor(() => {
      const del = fetchMock.mock.calls.find(
        ([u, i]) =>
          String(u).includes('/probe-targets/') &&
          (i as RequestInit | undefined)?.method === 'DELETE',
      )
      expect(del).toBeTruthy()
    })

    const del = fetchMock.mock.calls.find(
      ([u, i]) =>
        String(u).includes('/probe-targets/') &&
        (i as RequestInit | undefined)?.method === 'DELETE',
    )
    expect(String(del?.[0])).toContain('/probe-targets/t1')
  })
})

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}
