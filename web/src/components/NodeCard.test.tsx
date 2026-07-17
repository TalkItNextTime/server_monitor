import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { NodeCard, regionFlag, type CardStyle } from './NodeCard'
import { CardStyleToggle, useCardStyle } from './CardStyleToggle'
import type { PublicNodeView } from '../api/publicTypes'

const mockTheme = vi.hoisted(() => ({ theme: null as unknown, loading: false, reload: vi.fn() }))

vi.mock('../theme/siteTheme', () => ({
  useSiteTheme: () => mockTheme,
}))

function node(partial: Partial<PublicNodeView> = {}): PublicNodeView {
  return {
    public_id: 'abc123',
    alias: '美国1',
    region: 'US',
    online: true,
    status: 'online',
    cpu_percent: 42.5,
    mem_percent: 61.2,
    disk_percent: 30,
    rx_bps: 1024,
    tx_bps: 2048,
    traffic_used_bytes: 500 * 1024 ** 3,
    traffic_limit_bytes: 1024 ** 4,
    traffic_meter: 'total',
    last_sample_ts: new Date(Date.now() - 3 * 60_000).toISOString(),
    ...partial,
  }
}

function renderCard(n: PublicNodeView, variant: CardStyle) {
  return render(
    <MemoryRouter>
      <NodeCard node={n} variant={variant} />
    </MemoryRouter>,
  )
}

describe('NodeCard', () => {
  const variants: CardStyle[] = ['ring', 'compact', 'bars']

  for (const variant of variants) {
    it(`${variant} variant renders alias, speeds, and traffic`, () => {
      const { container } = renderCard(node(), variant)
      expect(screen.getByText('美国1')).toBeTruthy()
      expect(screen.getByText(/↑ 2\.00 KiB\/s/)).toBeTruthy()
      expect(screen.getByText(/↓ 1\.00 KiB\/s/)).toBeTruthy()
      expect(screen.getByText('月流量（合计）')).toBeTruthy()
      expect(screen.getByText(/500 GiB \/ 1\.00 TiB/)).toBeTruthy()
      const card = container.querySelector('a.node-card')
      expect(card?.className).toContain(`node-card--${variant}`)
      expect(card?.getAttribute('href')).toBe('/nodes/abc123')
    })
  }

  it('offline node keeps last data and shows badge with offline class', () => {
    const { container } = renderCard(node({ online: false, status: 'offline' }), 'ring')
    const card = container.querySelector('a.node-card')
    expect(card?.className).toContain('node-card--offline')
    expect(screen.getByText(/暂时下线 · 3m ago/)).toBeTruthy()
    // Frozen last values still rendered.
    expect(screen.getByText('43%')).toBeTruthy()
  })

  it('online node has no offline class or badge', () => {
    const { container } = renderCard(node(), 'ring')
    expect(container.querySelector('.node-card--offline')).toBeNull()
    expect(screen.queryByText(/暂时下线/)).toBeNull()
  })

  it('renders region flag for US and none for empty region', () => {
    renderCard(node(), 'ring')
    expect(screen.getByText('🇺🇸')).toBeTruthy()
    const { container } = renderCard(node({ region: undefined, public_id: 'x' }), 'ring')
    expect(container.querySelector('.node-card-flag')).toBeNull()
  })

  it('renders — for missing metrics without crashing', () => {
    renderCard(
      node({ cpu_percent: undefined, mem_percent: undefined, disk_percent: undefined }),
      'bars',
    )
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3)
  })

  it('traffic without limit shows used bytes but no bar', () => {
    const { container } = renderCard(node({ traffic_limit_bytes: undefined }), 'ring')
    expect(screen.getByText('500 GiB')).toBeTruthy()
    expect(container.querySelector('.node-card-traffic .linear-bar')).toBeNull()
  })

  it('labels rx meter as 下行', () => {
    renderCard(node({ traffic_meter: 'rx' }), 'ring')
    expect(screen.getByText('月流量（下行）')).toBeTruthy()
  })

  it('hides the traffic row entirely when used bytes are missing', () => {
    const { container } = renderCard(
      node({ traffic_used_bytes: undefined, traffic_limit_bytes: undefined }),
      'ring',
    )
    expect(container.querySelector('.node-card-traffic')).toBeNull()
  })

  it('compact variant renders the four row groups as direct children', () => {
    const { container } = renderCard(node(), 'compact')
    const card = container.querySelector('a.node-card--compact')
    expect(card).toBeTruthy()
    const children = Array.from(card!.children).map((c) => c.className)
    expect(children).toEqual([
      'node-card-header',
      'node-card-speeds',
      'node-card-compact-bars',
      'node-card-traffic',
    ])
  })
})

describe('regionFlag', () => {
  it('maps 2-letter codes to emoji and rejects bad input', () => {
    expect(regionFlag('US')).toBe('🇺🇸')
    expect(regionFlag('de')).toBe('🇩🇪')
    expect(regionFlag('')).toBe('')
    expect(regionFlag(undefined)).toBe('')
    expect(regionFlag('USA')).toBe('')
    expect(regionFlag('U1')).toBe('')
  })
})

function StyleProbe() {
  const [style, setStyle] = useCardStyle()
  return (
    <div>
      <span data-testid="style">{style}</span>
      <CardStyleToggle value={style} onChange={setStyle} />
    </div>
  )
}

describe('useCardStyle / CardStyleToggle', () => {
  beforeEach(() => {
    window.localStorage.clear()
    mockTheme.theme = null
  })

  it('defaults to site theme default_card_style', () => {
    mockTheme.theme = { default_card_style: 'bars' }
    render(<StyleProbe />)
    expect(screen.getByTestId('style').textContent).toBe('bars')
  })

  it('falls back to ring without theme', () => {
    render(<StyleProbe />)
    expect(screen.getByTestId('style').textContent).toBe('ring')
  })

  it('prefers a valid stored value and ignores invalid ones', () => {
    window.localStorage.setItem('sm-card-style', 'compact')
    mockTheme.theme = { default_card_style: 'bars' }
    const first = render(<StyleProbe />)
    expect(screen.getByTestId('style').textContent).toBe('compact')
    first.unmount()

    window.localStorage.setItem('sm-card-style', 'bogus')
    render(<StyleProbe />)
    expect(screen.getByTestId('style').textContent).toBe('bars')
  })

  it('persists changes to localStorage and updates aria-pressed', async () => {
    const user = userEvent.setup()
    render(<StyleProbe />)
    const compactBtn = screen.getByRole('button', { name: '紧凑' })
    expect(compactBtn.getAttribute('aria-pressed')).toBe('false')
    await user.click(compactBtn)
    expect(screen.getByTestId('style').textContent).toBe('compact')
    expect(window.localStorage.getItem('sm-card-style')).toBe('compact')
    expect(compactBtn.getAttribute('aria-pressed')).toBe('true')
  })

  it('onChange fires with the clicked style', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<CardStyleToggle value="ring" onChange={onChange} />)
    await user.click(screen.getByRole('button', { name: '直条' }))
    expect(onChange).toHaveBeenCalledWith('bars')
  })

  it('adopts the site default when the theme arrives after mount', () => {
    const { rerender } = render(<StyleProbe />)
    expect(screen.getByTestId('style').textContent).toBe('ring')
    mockTheme.theme = { default_card_style: 'bars' }
    rerender(<StyleProbe />)
    expect(screen.getByTestId('style').textContent).toBe('bars')
  })

  it('does not override a stored choice when the theme arrives late', () => {
    window.localStorage.setItem('sm-card-style', 'compact')
    const { rerender } = render(<StyleProbe />)
    expect(screen.getByTestId('style').textContent).toBe('compact')
    mockTheme.theme = { default_card_style: 'bars' }
    rerender(<StyleProbe />)
    expect(screen.getByTestId('style').textContent).toBe('compact')
  })
})
