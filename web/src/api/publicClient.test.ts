import { describe, expect, it, vi, beforeEach } from 'vitest'
import {
  PublicApiError,
  getPublicLatency,
  getPublicNodeDetail,
  getPublicNodes,
  getPublicSummary,
  getPublicTheme,
} from './publicClient'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('public api client', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('getPublicNodes calls GET /public/v1/nodes and unwraps the array', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ nodes: [{ public_id: 'p1', alias: 'a', online: true, status: 'online' }] }))
    vi.stubGlobal('fetch', fetchMock)

    const nodes = await getPublicNodes()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/public/v1/nodes')
    expect(init.method).toBe('GET')
    expect(nodes).toEqual([{ public_id: 'p1', alias: 'a', online: true, status: 'online' }])
  })

  it('omits credentials and never attaches a CSRF header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ nodes: [] }))
    vi.stubGlobal('fetch', fetchMock)

    await getPublicNodes()

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.credentials).toBe('omit')
    // No headers attached at all — certainly no X-CSRF-Token.
    const headers = (init.headers ?? {}) as Record<string, string>
    expect(headers['X-CSRF-Token']).toBeUndefined()
    expect(Object.keys(headers)).toHaveLength(0)
  })

  it('getPublicSummary parses the summary shape', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ online: 3, offline: 1, attention: 2, total: 4 }))
    vi.stubGlobal('fetch', fetchMock)

    const sum = await getPublicSummary()
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe('/public/v1/summary')
    expect(sum).toEqual({ online: 3, offline: 1, attention: 2, total: 4 })
  })

  it('getPublicTheme parses the theme shape', async () => {
    const theme = {
      theme_color: '#123456',
      panel_style: 'frosted',
      bg_type: 'image',
      bg_url: 'https://example/bg.png',
      default_card_style: 'ring',
      public_page_enabled: true,
    }
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(theme))
    vi.stubGlobal('fetch', fetchMock)

    const got = await getPublicTheme()
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe('/public/v1/theme')
    expect(got).toEqual(theme)
  })

  it('getPublicNodeDetail encodes the pid in the path', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ public_id: 'a b', alias: 'x', online: true, status: 'online' }))
    vi.stubGlobal('fetch', fetchMock)

    await getPublicNodeDetail('a b')
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe('/public/v1/nodes/a%20b')
  })

  it('getPublicLatency builds ?from=&to= and unwraps series', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ series: [{ label: '节点1', points: [] }] }))
    vi.stubGlobal('fetch', fetchMock)

    const series = await getPublicLatency('p1', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z')
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      '/public/v1/nodes/p1/latency?from=2026-01-01T00%3A00%3A00Z&to=2026-01-02T00%3A00%3A00Z',
    )
    expect(series).toEqual([{ label: '节点1', points: [] }])
  })

  it('getPublicLatency omits the query string when no params given', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ series: [] }))
    vi.stubGlobal('fetch', fetchMock)

    await getPublicLatency('p1')
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe('/public/v1/nodes/p1/latency')
  })

  it('maps 404 to PublicApiError with code not_found', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ error: 'not_found', message: 'not found' }, 404)),
    )

    await expect(getPublicNodeDetail('missing')).rejects.toMatchObject({
      name: 'PublicApiError',
      status: 404,
      code: 'not_found',
      message: 'not found',
    })
  })

  it('maps 429 to PublicApiError with code rate_limited', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ error: 'rate_limited', message: 'too many requests' }, 429)),
    )

    const err = await getPublicSummary().catch((e) => e)
    expect(err).toBeInstanceOf(PublicApiError)
    expect(err.status).toBe(429)
    expect(err.code).toBe('rate_limited')
    expect(err.isRateLimited).toBe(true)
  })

  it('falls back to HTTP code/message on a non-JSON error body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('<html>oops</html>', { status: 500, statusText: 'Server Error' })),
    )

    const err = await getPublicSummary().catch((e) => e)
    expect(err).toBeInstanceOf(PublicApiError)
    expect(err.status).toBe(500)
    expect(err.code).toBe('http_500')
    expect(err.message).toBe('Server Error')
  })
})
