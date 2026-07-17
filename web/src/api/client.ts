import { APIError } from './errors'
import { getCSRFToken } from './csrf'
import type {
  AgentProfileInput,
  AgentProfileView,
  AgentView,
  AgentsListResponse,
  AuthStatus,
  CreateTokenRequest,
  CreateTokenResponse,
  HistoryResult,
  LoginResponse,
  ProbeTarget,
  ProbeTargetsResponse,
  RevokeResponse,
  SessionResponse,
  SiteSettings,
} from './types'

export type RequestOptions = {
  method?: string
  body?: unknown
  signal?: AbortSignal
  /** When true, attach X-CSRF-Token from sm_csrf cookie. */
  csrf?: boolean
  /** Skip global 401 redirect (login/status/session probes). */
  skipAuthRedirect?: boolean
}

let onUnauthorized: (() => void) | null = null

/** Register a global 401 handler (typically navigate to /login). */
export function setUnauthorizedHandler(handler: (() => void) | null) {
  onUnauthorized = handler
}

async function parseError(res: Response): Promise<APIError> {
  let code = `http_${res.status}`
  let message = res.statusText || `Request failed (${res.status})`
  try {
    const data = (await res.json()) as { error?: string; message?: string }
    if (data?.error) code = data.error
    if (data?.message) message = data.message
    return new APIError(res.status, code, message, {
      error: code,
      message,
    })
  } catch {
    return new APIError(res.status, code, message)
  }
}

export async function apiRequest<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  }
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  if (opts.csrf) {
    const token = getCSRFToken()
    if (token) {
      headers['X-CSRF-Token'] = token
    }
  }

  const res = await fetch(path, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    credentials: 'include',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal,
  })

  if (res.status === 401 && !opts.skipAuthRedirect) {
    onUnauthorized?.()
  }

  if (!res.ok) {
    throw await parseError(res)
  }

  if (res.status === 204) {
    return undefined as T
  }

  return (await res.json()) as T
}

export const api = {
  authStatus: (signal?: AbortSignal) =>
    apiRequest<AuthStatus>('/api/v1/auth/status', { signal, skipAuthRedirect: true }),

  login: (password: string, signal?: AbortSignal) =>
    apiRequest<LoginResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: { password },
      signal,
      skipAuthRedirect: true,
    }),

  session: (signal?: AbortSignal) =>
    apiRequest<SessionResponse>('/api/v1/auth/session', { signal, skipAuthRedirect: true }),

  logout: (signal?: AbortSignal) =>
    apiRequest<{ status: string }>('/api/v1/auth/logout', {
      method: 'POST',
      csrf: true,
      signal,
      skipAuthRedirect: true,
    }),

  listAgents: (signal?: AbortSignal) =>
    apiRequest<AgentsListResponse>('/api/v1/admin/agents', { signal }),

  getAgent: (id: string, signal?: AbortSignal) =>
    apiRequest<AgentView>(`/api/v1/admin/agents/${encodeURIComponent(id)}`, { signal }),

  agentMetrics: (
    id: string,
    params: { from?: string; to?: string; step?: string },
    signal?: AbortSignal,
  ) => {
    const q = new URLSearchParams()
    if (params.from) q.set('from', params.from)
    if (params.to) q.set('to', params.to)
    if (params.step) q.set('step', params.step)
    const qs = q.toString()
    return apiRequest<HistoryResult>(
      `/api/v1/admin/agents/${encodeURIComponent(id)}/metrics${qs ? `?${qs}` : ''}`,
      { signal },
    )
  },

  createEnrollmentToken: (body: CreateTokenRequest, signal?: AbortSignal) =>
    apiRequest<CreateTokenResponse>('/api/v1/admin/enrollment-tokens', {
      method: 'POST',
      body,
      csrf: true,
      signal,
    }),

  revokeAgent: (id: string, signal?: AbortSignal) =>
    apiRequest<RevokeResponse>(`/api/v1/admin/agents/${encodeURIComponent(id)}/revoke`, {
      method: 'POST',
      csrf: true,
      signal,
    }),

  getAgentProfile: (id: string, signal?: AbortSignal) =>
    apiRequest<AgentProfileView>(
      `/api/v1/admin/agents/${encodeURIComponent(id)}/profile`,
      { signal },
    ),

  putAgentProfile: (id: string, body: AgentProfileInput, signal?: AbortSignal) =>
    apiRequest<{ status: string }>(
      `/api/v1/admin/agents/${encodeURIComponent(id)}/profile`,
      { method: 'PUT', body, csrf: true, signal },
    ),

  listProbeTargets: (id: string, signal?: AbortSignal) =>
    apiRequest<ProbeTargetsResponse>(
      `/api/v1/admin/agents/${encodeURIComponent(id)}/probe-targets`,
      { signal },
    ),

  createProbeTarget: (
    id: string,
    body: { label: string; address: string },
    signal?: AbortSignal,
  ) =>
    apiRequest<ProbeTarget>(
      `/api/v1/admin/agents/${encodeURIComponent(id)}/probe-targets`,
      { method: 'POST', body, csrf: true, signal },
    ),

  deleteProbeTarget: (id: string, tid: string, signal?: AbortSignal) =>
    apiRequest<{ status: string }>(
      `/api/v1/admin/agents/${encodeURIComponent(id)}/probe-targets/${encodeURIComponent(tid)}`,
      { method: 'DELETE', csrf: true, signal },
    ),

  getSiteSettings: (signal?: AbortSignal) =>
    apiRequest<SiteSettings>('/api/v1/admin/site-settings', { signal }),

  putSiteSettings: (body: SiteSettings, signal?: AbortSignal) =>
    apiRequest<{ status: string }>('/api/v1/admin/site-settings', {
      method: 'PUT',
      body,
      csrf: true,
      signal,
    }),
}
