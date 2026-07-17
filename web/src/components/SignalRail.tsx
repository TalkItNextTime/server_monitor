import type { AgentView } from '../api/types'
import { agentFleetState, fleetStateLabel } from '../lib/agentStatus'

export function SignalRail({ agents }: { agents: AgentView[] }) {
  const sorted = [...agents].sort((a, b) => a.hostname.localeCompare(b.hostname))

  return (
    <div className="signal-rail" role="img" aria-label={describeRail(sorted)}>
      <div className="signal-ticks">
        {sorted.length === 0 ? (
          <div className="signal-tick" data-state="offline" title="No agents enrolled" />
        ) : (
          sorted.map((a) => {
            const state = agentFleetState(a)
            return (
              <div
                key={a.id}
                className="signal-tick"
                data-state={state}
                title={`${a.hostname}: ${fleetStateLabel(state)}`}
              />
            )
          })
        )}
      </div>
      <table className="sr-only">
        <caption>Fleet signal rail — agent online status</caption>
        <thead>
          <tr>
            <th scope="col">Hostname</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((a) => (
            <tr key={a.id}>
              <td>{a.hostname}</td>
              <td>{fleetStateLabel(agentFleetState(a))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function describeRail(agents: AgentView[]): string {
  if (agents.length === 0) return 'Fleet signal rail empty — no agents enrolled'
  const counts = { online: 0, offline: 0, attention: 0, critical: 0, revoked: 0 }
  for (const a of agents) {
    counts[agentFleetState(a)]++
  }
  return `Fleet signal rail: ${agents.length} agents — ${counts.online} online, ${counts.offline} offline, ${counts.attention + counts.critical} attention, ${counts.revoked} revoked`
}
