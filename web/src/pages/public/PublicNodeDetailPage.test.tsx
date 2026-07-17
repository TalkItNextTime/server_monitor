import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PublicNodeDetailPage } from './PublicNodeDetailPage'
import { PublicApiError } from '../../api/publicClient'
import { buildAlignedData } from '../../components/PublicLatencyChart'
import type { PublicLatencySeries, PublicNodeDetail } from '../../api/publicTypes'

const mocks = vi.hoisted(() => ({
  getPublicNodeDetail: vi.fn(),
  getPublicLatency: vi.fn(),
}))

vi.mock('../../api/publicClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/publicClient')>()
  return {
    ...actual,
    getPublicNodeDetail: mocks.getPublicNodeDetail,
    getPublicLatency: mocks.getPublicLatency,
  }
})

const detail: PublicNodeDetail = {
  public_id: 'a1',
  alias: '香港1',
  region: 'HK',
  online: true,
  status: 'online',
  cpu_percent: 12.3,
  mem_percent: 55,
  disk_percent: 40,
  rx_bps: 1024,
  tx_bps: 2048,
  traffic_used_bytes: 100 * 1024 ** 3,
  traffic_limit_bytes: 1024 ** 4,
  mem_total_bytes: 8 * 1024 ** 3,
  mem_used_bytes: 4 * 1024 ** 3,
  timezone: 'Asia/Hong_Kong',
  uptime_seconds: 42 * 86400 + 3 * 3600,
  disks: [
    { mount: '/', total_bytes: 100 * 1024 ** 3, used_bytes: 40 * 1024 ** 3, usage_percent: 40 },
    { mount: '/data', total_bytes: 200 * 1024 ** 3, used_bytes: 10 * 1024 ** 3, usage_percent: 5 },
  ],
}

const latency: PublicLatencySeries[] = [
  {
    label: '到香港',
    points: [
      { ts: '2026-07-16T00:00:00Z', rtt_ms: 12.5 },
      { ts: '2026-07-16T00:00:10Z', rtt_ms: null },
    ],
  },
  {
    label: '节点2',
    points: [
      { ts: '2026-07-16T00:00:05Z', rtt_ms: 80 },
      { ts: '2026-07-16T00:00:10Z', rtt_ms: 81 },
    ],
  },
]

function renderPage(pid = 'a1') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/nodes/${pid}`]}>
        <Routes>
          <Route path="/nodes/:pid" element={<PublicNodeDetailPage />} />
          <Route path="/" element={<div>overview</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('PublicNodeDetailPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getPublicNodeDetail.mockResolvedValue(detail)
    mocks.getPublicLatency.mockResolvedValue(latency)
  })

  it('renders alias, status, memory absolute, timezone, uptime, disks', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText('香港1')).toBeInTheDocument())
    expect(screen.getByText('在线')).toBeInTheDocument()
    expect(screen.getByText('4.00 GiB / 8.00 GiB')).toBeInTheDocument()
    expect(screen.getByText('Asia/Hong_Kong')).toBeInTheDocument()
    expect(screen.getByText('42 天 3 小时')).toBeInTheDocument()
    expect(screen.getByText('/data')).toBeInTheDocument()
    expect(screen.getByText('100 GiB / 1.00 TiB')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /返回/ })).toHaveAttribute('href', '/')
  })

  it('renders latency chart host for mocked series', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText('香港1')).toBeInTheDocument())
    // jsdom lacks canvas: uPlot mount is skipped but the chart host renders.
    await waitFor(() =>
      expect(screen.getByRole('img', { name: '延迟图表' })).toBeInTheDocument(),
    )
    expect(screen.queryByText('暂无探测数据')).toBeNull()
  })

  it('shows 暂无探测数据 for empty series', async () => {
    mocks.getPublicLatency.mockResolvedValue([])
    renderPage()
    await waitFor(() => expect(screen.getByText('暂无探测数据')).toBeInTheDocument())
  })

  it('404 renders 节点不存在或未公开', async () => {
    mocks.getPublicNodeDetail.mockRejectedValue(new PublicApiError(404, 'not_found', 'nope'))
    mocks.getPublicLatency.mockRejectedValue(new PublicApiError(404, 'not_found', 'nope'))
    renderPage('missing')
    await waitFor(() => expect(screen.getByText('节点不存在或未公开')).toBeInTheDocument())
  })

  it('non-404 error renders an alert', async () => {
    mocks.getPublicNodeDetail.mockRejectedValue(new PublicApiError(500, 'internal', 'boom'))
    renderPage()
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())
    expect(screen.getByRole('alert').textContent).toContain('boom')
  })
})

describe('buildAlignedData', () => {
  it('aligns series on the union of timestamps with null gaps', () => {
    const data = buildAlignedData(latency)
    // Union: 00, 05, 10 → three x points.
    expect(data[0]).toEqual([
      Math.floor(Date.parse('2026-07-16T00:00:00Z') / 1000),
      Math.floor(Date.parse('2026-07-16T00:00:05Z') / 1000),
      Math.floor(Date.parse('2026-07-16T00:00:10Z') / 1000),
    ])
    expect(data[1]).toEqual([12.5, null, null]) // failed probe → null
    expect(data[2]).toEqual([null, 80, 81]) // missing timestamp → null
  })

  it('handles empty input', () => {
    const data = buildAlignedData([])
    expect(data[0]).toEqual([])
    expect(data.length).toBe(1)
  })
})
