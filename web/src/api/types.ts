export type APIErrorBody = {
  error: string
  message: string
}

export type AuthStatus = {
  initialized: boolean
}

export type LoginResponse = {
  csrf_token: string
  expires_at: string
}

export type SessionResponse = {
  authenticated: boolean
  expires_at?: string
}

export type MemoryMetrics = {
  total_bytes?: number
  used_bytes?: number
  available_bytes?: number
  usage_percent?: number
}

export type LoadMetrics = {
  load1?: number
  load5?: number
  load15?: number
}

export type NetworkMetrics = {
  rx_bytes_per_second?: number
  tx_bytes_per_second?: number
  rx_bytes_total?: number
  tx_bytes_total?: number
}

export type TrafficMetrics = {
  rx_bytes?: number
  tx_bytes?: number
  cycle_key?: string
}

export type DiskMetrics = {
  mount?: string
  device?: string
  fs_type?: string
  total_bytes?: number
  used_bytes?: number
  free_bytes?: number
  usage_percent?: number
}

export type NICMetrics = {
  name?: string
  rx_bytes_total?: number
  tx_bytes_total?: number
  rx_bytes_per_second?: number
  tx_bytes_per_second?: number
}

export type LatestMetrics = {
  timestamp: string
  cpu_usage_percent?: number
  memory?: MemoryMetrics
  load?: LoadMetrics
  network?: NetworkMetrics
  traffic?: TrafficMetrics
  disks?: DiskMetrics[]
  nics?: NICMetrics[]
  max_disk_usage_percent?: number
}

export type AgentView = {
  id: string
  hostname: string
  os: string
  arch: string
  agent_version: string
  status: 'active' | 'revoked' | string
  created_at: string
  last_seen_at: string | null
  online: boolean
  latest?: LatestMetrics | null
  metadata?: Record<string, unknown>
  warnings?: string[]
}

export type AgentsListResponse = {
  agents: AgentView[]
}

export type HistoryPoint = {
  ts: string
  cpu_usage_percent?: number
  memory_usage_percent?: number
  rx_bytes_per_second?: number
  tx_bytes_per_second?: number
  traffic_rx_bytes?: number
  traffic_tx_bytes?: number
}

export type HistoryResult = {
  agent_id: string
  from: string
  to: string
  step_seconds: number
  points: HistoryPoint[]
  omitted_malformed: number
  warning?: string
}

export type CreateTokenRequest = {
  ttl_seconds: number
  label?: string
}

export type CreateTokenResponse = {
  token: string
  expires_at: string
  id: string
}

export type RevokeResponse = {
  status: string
  id: string
}

export type AgentProfileView = {
  agent_id: string
  public_id: string
  alias: string
  region_code: string
  public_enabled: boolean
  traffic_limit_bytes: number
  traffic_meter: 'rx' | 'tx' | 'total'
  sort_weight: number
}

export type AgentProfileInput = {
  alias: string
  region_code: string
  public_enabled: boolean
  traffic_limit_bytes: number
  traffic_meter: 'rx' | 'tx' | 'total'
  sort_weight: number
}

export type ProbeTarget = {
  id: string
  label: string
  address: string
  enabled: boolean
}

export type ProbeTargetsResponse = {
  targets: ProbeTarget[]
}

export type SiteSettings = {
  public_page_enabled: boolean
  theme_color: string
  panel_style: 'solid' | 'frosted' | 'transparent'
  bg_type: 'none' | 'image' | 'video'
  bg_url: string
  default_card_style: 'ring' | 'compact' | 'bars'
}
