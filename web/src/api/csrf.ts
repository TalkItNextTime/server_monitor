const CSRF_COOKIE = 'sm_csrf'

/** Read a cookie value by name (browser only). */
export function getCookie(name: string): string | null {
  if (typeof document === 'undefined') return null
  const parts = document.cookie ? document.cookie.split(';') : []
  for (const part of parts) {
    const idx = part.indexOf('=')
    if (idx === -1) continue
    const key = part.slice(0, idx).trim()
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim())
    }
  }
  return null
}

export function getCSRFToken(): string | null {
  return getCookie(CSRF_COOKIE)
}

export { CSRF_COOKIE }
