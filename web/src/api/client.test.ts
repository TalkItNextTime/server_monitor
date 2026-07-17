import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { getCSRFToken, getCookie } from './csrf'
import { api, apiRequest, setUnauthorizedHandler } from './client'
import { APIError } from './errors'

describe('csrf helpers', () => {
  afterEach(() => {
    document.cookie = 'sm_csrf=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/'
  })

  it('reads sm_csrf cookie', () => {
    document.cookie = 'sm_csrf=token-abc; path=/'
    expect(getCookie('sm_csrf')).toBe('token-abc')
    expect(getCSRFToken()).toBe('token-abc')
  })
})

describe('api client', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    setUnauthorizedHandler(null)
    document.cookie = 'sm_csrf=csrf-value; path=/'
  })

  afterEach(() => {
    document.cookie = 'sm_csrf=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/'
  })

  it('sends credentials include and CSRF header on state-changing requests', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ token: 'raw', expires_at: 't', id: '1' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await api.createEnrollmentToken({ ttl_seconds: 3600 })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/v1/admin/enrollment-tokens')
    expect(init.credentials).toBe('include')
    expect(init.method).toBe('POST')
    const headers = init.headers as Record<string, string>
    expect(headers['X-CSRF-Token']).toBe('csrf-value')
    expect(headers['Content-Type']).toBe('application/json')
  })

  it('throws typed APIError with body fields', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'csrf_invalid', message: 'invalid CSRF token' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    await expect(api.revokeAgent('a1')).rejects.toMatchObject({
      name: 'APIError',
      status: 403,
      code: 'csrf_invalid',
      message: 'invalid CSRF token',
    })
  })

  it('invokes unauthorized handler on 401 unless skipped', async () => {
    const on401 = vi.fn()
    setUnauthorizedHandler(on401)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'unauthorized', message: 'authentication required' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    await expect(api.listAgents()).rejects.toBeInstanceOf(APIError)
    expect(on401).toHaveBeenCalled()

    on401.mockClear()
    await expect(apiRequest('/api/v1/auth/session', { skipAuthRedirect: true })).rejects.toBeInstanceOf(
      APIError,
    )
    expect(on401).not.toHaveBeenCalled()
  })
})
