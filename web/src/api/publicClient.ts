// Public status API client. Unauthenticated by design: no credentials, no CSRF,
// no 401 redirect — the public page must never trigger auth flows.
import type {
  PublicLatencySeries,
  PublicNodeDetail,
  PublicNodeView,
  PublicSummary,
  PublicTheme,
} from './publicTypes'

export class PublicApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'PublicApiError'
    this.status = status
    this.code = code
  }

  get isNotFound() {
    return this.status === 404
  }

  get isRateLimited() {
    return this.status === 429
  }
}

export function isPublicApiError(err: unknown): err is PublicApiError {
  return err instanceof PublicApiError
}

async function publicGet<T>(path: string): Promise<T> {
  const res = await fetch(path, {
    method: 'GET',
    // Zero cookie coupling: the public page works without any auth state.
    credentials: 'omit',
  })
  if (!res.ok) {
    let code = `http_${res.status}`
    let message = res.statusText || `Request failed (${res.status})`
    try {
      const body = (await res.json()) as { error?: string; message?: string }
      if (body?.error) code = body.error
      if (body?.message) message = body.message
    } catch {
      // Non-JSON error body: keep the HTTP fallback code/message.
    }
    throw new PublicApiError(res.status, code, message)
  }
  return (await res.json()) as T
}

export const getPublicTheme = () => publicGet<PublicTheme>('/public/v1/theme')

export const getPublicSummary = () => publicGet<PublicSummary>('/public/v1/summary')

export const getPublicNodes = () =>
  publicGet<{ nodes: PublicNodeView[] }>('/public/v1/nodes').then((r) => r.nodes)

export const getPublicNodeDetail = (pid: string) =>
  publicGet<PublicNodeDetail>(`/public/v1/nodes/${encodeURIComponent(pid)}`)

export const getPublicLatency = (pid: string, from?: string, to?: string) => {
  const q = new URLSearchParams()
  if (from) q.set('from', from)
  if (to) q.set('to', to)
  const qs = q.toString()
  return publicGet<{ series: PublicLatencySeries[] }>(
    `/public/v1/nodes/${encodeURIComponent(pid)}/latency${qs ? `?${qs}` : ''}`,
  ).then((r) => r.series)
}
