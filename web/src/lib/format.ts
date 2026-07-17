const rateUnits = ['B/s', 'KiB/s', 'MiB/s', 'GiB/s', 'TiB/s'] as const
const byteUnits = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'] as const

function scale(value: number, units: readonly string[]): string {
  if (!Number.isFinite(value)) return '—'
  let v = Math.abs(value)
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  const sign = value < 0 ? '-' : ''
  const digits = v >= 100 || i === 0 ? 0 : v >= 10 ? 1 : 2
  return `${sign}${v.toFixed(digits)} ${units[i]}`
}

export function formatBytes(n?: number | null): string {
  if (n == null) return '—'
  return scale(n, byteUnits)
}

export function formatRate(n?: number | null): string {
  if (n == null) return '—'
  return scale(n, rateUnits)
}

export function formatPercent(n?: number | null, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return '—'
  return `${n.toFixed(digits)}%`
}

export function formatRelative(iso?: string | null, now = Date.now()): string {
  if (!iso) return 'never'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return '—'
  const delta = Math.round((now - t) / 1000)
  if (Math.abs(delta) < 5) return 'just now'
  const abs = Math.abs(delta)
  const suffix = delta >= 0 ? 'ago' : 'from now'
  if (abs < 60) return `${abs}s ${suffix}`
  if (abs < 3600) return `${Math.floor(abs / 60)}m ${suffix}`
  if (abs < 86400) return `${Math.floor(abs / 3600)}h ${suffix}`
  return `${Math.floor(abs / 86400)}d ${suffix}`
}

export function formatUptime(seconds?: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.floor(seconds)
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const mins = Math.floor((total % 3600) / 60)
  if (days > 0) return `${days} 天 ${hours} 小时`
  if (hours > 0) return `${hours} 小时 ${mins} 分`
  return `${mins} 分`
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}
