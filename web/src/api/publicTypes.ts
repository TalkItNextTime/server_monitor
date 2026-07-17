// Types mirroring the Go public API (internal/server/publicapi).
// Field names must match the Go json tags exactly; the Go is the source of truth.

export type PublicTheme = {
  theme_color: string
  panel_style: 'solid' | 'frosted' | 'transparent'
  bg_type: 'none' | 'image' | 'video'
  bg_url: string
  default_card_style: 'ring' | 'compact' | 'bars'
  public_page_enabled: boolean
}

export type PublicSummary = {
  online: number
  offline: number
  attention: number
  total: number
}

export type PublicNodeView = {
  public_id: string
  alias: string
  region?: string
  online: boolean
  status: 'online' | 'offline' | 'attention' | 'critical'
  cpu_percent?: number
  mem_percent?: number
  disk_percent?: number
  rx_bps?: number
  tx_bps?: number
  traffic_used_bytes?: number
  traffic_limit_bytes?: number
  traffic_meter?: 'rx' | 'tx' | 'total'
  last_sample_ts?: string
}

export type PublicDiskView = {
  mount: string
  total_bytes?: number
  used_bytes?: number
  usage_percent?: number
}

export type PublicNodeDetail = PublicNodeView & {
  mem_total_bytes?: number
  mem_used_bytes?: number
  timezone?: string
  uptime_seconds?: number
  core_count?: number
  disks?: PublicDiskView[]
}

export type PublicLatencyPoint = {
  ts: string
  /** null means the probe failed at this timestamp. */
  rtt_ms: number | null
}

export type PublicLatencySeries = {
  label: string
  points: PublicLatencyPoint[]
}
