import { describe, expect, it } from 'vitest'
import { agentFleetState, summarizeFleet } from './agentStatus'
import type { AgentView } from '../api/types'
import { formatBytes, formatPercent, formatRate } from './format'

function base(p: Partial<AgentView> = {}): AgentView {
  return {
    id: '1',
    hostname: 'h',
    os: 'linux',
    arch: 'amd64',
    agent_version: '1',
    status: 'active',
    created_at: 't',
    last_seen_at: 't',
    online: true,
    ...p,
  }
}

describe('agent status helpers', () => {
  it('classifies online/offline/attention/revoked', () => {
    expect(agentFleetState(base({ online: true }))).toBe('online')
    expect(agentFleetState(base({ online: false }))).toBe('offline')
    expect(agentFleetState(base({ status: 'revoked', online: false }))).toBe('revoked')
    expect(
      agentFleetState(
        base({
          online: true,
          latest: { timestamp: 't', cpu_usage_percent: 95 },
        }),
      ),
    ).toBe('attention')
  })

  it('summarizes fleet counts and rates', () => {
    const s = summarizeFleet([
      base({
        id: 'a',
        online: true,
        latest: {
          timestamp: 't',
          network: { rx_bytes_per_second: 10, tx_bytes_per_second: 20 },
        },
      }),
      base({ id: 'b', online: false }),
    ])
    expect(s.total).toBe(2)
    expect(s.online).toBe(1)
    expect(s.offline).toBe(1)
    expect(s.rx).toBe(10)
    expect(s.tx).toBe(20)
  })
})

describe('format helpers', () => {
  it('formats bytes rates and percents', () => {
    expect(formatBytes(1024)).toMatch(/KiB/)
    expect(formatRate(2048)).toMatch(/KiB\/s/)
    expect(formatPercent(12.34)).toBe('12.3%')
    expect(formatPercent(null)).toBe('—')
  })
})
