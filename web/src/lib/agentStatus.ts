import type { AgentView } from '../api/types'

export type FleetState = 'online' | 'offline' | 'attention' | 'critical' | 'revoked'

const ATTENTION_CPU = 90
const ATTENTION_MEM = 90
const ATTENTION_DISK = 90

export function agentFleetState(agent: AgentView): FleetState {
  if (agent.status === 'revoked') return 'revoked'
  if (!agent.online) return 'offline'
  const cpu = agent.latest?.cpu_usage_percent
  const mem = agent.latest?.memory?.usage_percent
  const disk = agent.latest?.max_disk_usage_percent
  const critical =
    (cpu != null && cpu >= 98) ||
    (mem != null && mem >= 98) ||
    (disk != null && disk >= 98)
  if (critical) return 'critical'
  const attention =
    (cpu != null && cpu >= ATTENTION_CPU) ||
    (mem != null && mem >= ATTENTION_MEM) ||
    (disk != null && disk >= ATTENTION_DISK)
  if (attention) return 'attention'
  return 'online'
}

export function fleetStateLabel(state: FleetState): string {
  switch (state) {
    case 'online':
      return 'Online'
    case 'offline':
      return 'Offline'
    case 'attention':
      return 'Attention'
    case 'critical':
      return 'Critical'
    case 'revoked':
      return 'Revoked'
  }
}

export function summarizeFleet(agents: AgentView[]) {
  let online = 0
  let offline = 0
  let attention = 0
  let rx = 0
  let tx = 0
  for (const a of agents) {
    const state = agentFleetState(a)
    if (state === 'online') online++
    else if (state === 'attention' || state === 'critical') {
      attention++
      if (a.online) online++
    } else if (state === 'offline' || state === 'revoked') {
      offline++
    }
    rx += a.latest?.network?.rx_bytes_per_second ?? 0
    tx += a.latest?.network?.tx_bytes_per_second ?? 0
  }
  return {
    total: agents.length,
    online,
    offline,
    attention,
    rx,
    tx,
  }
}
