import { agentFleetState, fleetStateLabel, type FleetState } from '../lib/agentStatus'
import type { AgentView } from '../api/types'

const icons: Record<FleetState, string> = {
  online: '●',
  offline: '○',
  attention: '▲',
  critical: '■',
  revoked: '×',
}

export function StatusBadge({
  agent,
  state: forced,
}: {
  agent?: AgentView
  state?: FleetState
}) {
  const state = forced ?? (agent ? agentFleetState(agent) : 'offline')
  const label = fleetStateLabel(state)
  return (
    <span className={`badge badge-${state}`} title={label}>
      <span className="badge-dot" aria-hidden="true" />
      <span aria-hidden="true">{icons[state]}</span>
      <span>{label}</span>
    </span>
  )
}
