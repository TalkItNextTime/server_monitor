import { useEffect, useMemo, useRef, useState } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { formatDateTime, formatPercent, formatRate } from '../lib/format'
import type { HistoryPoint } from '../api/types'

export type ChartSeries = {
  key: keyof HistoryPoint
  label: string
  color: string
  format: (v: number | null | undefined) => string
}

type Props = {
  title: string
  points: HistoryPoint[]
  series: ChartSeries[]
  emptyMessage?: string
  loading?: boolean
  error?: string | null
}

export function MetricChart({
  title,
  points,
  series,
  emptyMessage = 'No samples in this range.',
  loading,
  error,
}: Props) {
  const [tableView, setTableView] = useState(false)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const plotRef = useRef<uPlot | null>(null)
  const tooltipRef = useRef<HTMLDivElement | null>(null)

  const data = useMemo(() => {
    const xs = points.map((p) => Math.floor(Date.parse(p.ts) / 1000))
    const ys = series.map((s) =>
      points.map((p) => {
        const v = p[s.key]
        return typeof v === 'number' && Number.isFinite(v) ? v : null
      }),
    )
    return [xs, ...ys] as uPlot.AlignedData
  }, [points, series])

  useEffect(() => {
    if (tableView || loading || error || points.length === 0) {
      plotRef.current?.destroy()
      plotRef.current = null
      return
    }
    const el = hostRef.current
    if (!el) return

    // jsdom (and some test envs) lack canvas — skip chart mount, table remains available.
    const canvasProbe = document.createElement('canvas')
    if (typeof canvasProbe.getContext !== 'function' || !canvasProbe.getContext('2d')) {
      return
    }

    const tooltip = document.createElement('div')
    tooltip.className = 'u-tooltip'
    tooltip.style.display = 'none'
    el.appendChild(tooltip)
    tooltipRef.current = tooltip

    const opts: uPlot.Options = {
      width: el.clientWidth || 600,
      height: el.clientHeight || 220,
      class: 'sm-uplot',
      cursor: {
        drag: { x: false, y: false },
        focus: { prox: 24 },
        points: { size: 6 },
      },
      legend: { show: true },
      scales: {
        x: { time: true },
        y: { auto: true },
      },
      axes: [
        {
          stroke: getCss('--chart-axis'),
          grid: { stroke: getCss('--chart-grid'), width: 1 },
          ticks: { stroke: getCss('--chart-axis') },
          font: '12px Cascadia Mono, monospace',
        },
        {
          stroke: getCss('--chart-axis'),
          grid: { stroke: getCss('--chart-grid'), width: 1 },
          ticks: { stroke: getCss('--chart-axis') },
          font: '12px Cascadia Mono, monospace',
          size: 52,
        },
      ],
      series: [
        {},
        ...series.map((s) => ({
          label: s.label,
          stroke: s.color,
          width: 2,
          points: { show: false },
          value: (_u: uPlot, v: number | null) => (v == null ? '—' : s.format(v)),
        })),
      ],
      hooks: {
        setCursor: [
          (u) => {
            const idx = u.cursor.idx
            if (idx == null || idx < 0 || !tooltipRef.current) {
              if (tooltipRef.current) tooltipRef.current.style.display = 'none'
              return
            }
            const ts = u.data[0][idx]
            const lines = series.map((s, i) => {
              const v = u.data[i + 1][idx] as number | null
              return `${s.label}: ${s.format(v)}`
            })
            tooltipRef.current.style.display = 'block'
            tooltipRef.current.innerHTML = `<div>${formatDateTime(new Date(ts * 1000).toISOString())}</div>${lines.map((l) => `<div>${l}</div>`).join('')}`
            const left = (u.cursor.left ?? 0) + 12
            const top = (u.cursor.top ?? 0) + 12
            tooltipRef.current.style.left = `${left}px`
            tooltipRef.current.style.top = `${top}px`
          },
        ],
      },
    }

    plotRef.current?.destroy()
    plotRef.current = new uPlot(opts, data, el)

    const ro = new ResizeObserver(() => {
      if (!plotRef.current || !hostRef.current) return
      plotRef.current.setSize({
        width: hostRef.current.clientWidth,
        height: hostRef.current.clientHeight,
      })
    })
    ro.observe(el)

    return () => {
      ro.disconnect()
      plotRef.current?.destroy()
      plotRef.current = null
      tooltip.remove()
    }
  }, [data, series, tableView, loading, error, points.length])

  return (
    <section className="panel chart-panel" aria-label={title}>
      <div className="panel-header">
        <div className="panel-title">{title}</div>
        <div className="segmented" role="group" aria-label={`${title} view mode`}>
          <button type="button" aria-pressed={!tableView} onClick={() => setTableView(false)}>
            Chart
          </button>
          <button type="button" aria-pressed={tableView} onClick={() => setTableView(true)}>
            Table
          </button>
        </div>
      </div>
      <div className="panel-body">
        {loading && <div className="skeleton" style={{ height: '14rem' }} aria-busy="true" />}
        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}
        {!loading && !error && points.length === 0 && (
          <div className="empty-state">
            <p className="muted" style={{ margin: 0 }}>
              {emptyMessage}
            </p>
          </div>
        )}
        {!loading && !error && points.length > 0 && !tableView && (
          <div ref={hostRef} className="chart-host" role="img" aria-label={`${title} chart`} />
        )}
        {!loading && !error && points.length > 0 && tableView && (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  {series.map((s) => (
                    <th key={s.key} scope="col">
                      {s.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {points.map((p) => (
                  <tr key={p.ts}>
                    <td className="mono">{formatDateTime(p.ts)}</td>
                    {series.map((s) => {
                      const raw = p[s.key]
                      const num = typeof raw === 'number' ? raw : null
                      return (
                        <td key={s.key} className="mono">
                          {s.format(num)}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
}

function getCss(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888'
}

export const cpuSeries = (): ChartSeries[] => [
  {
    key: 'cpu_usage_percent',
    label: 'CPU %',
    color: 'var(--series-cpu)',
    format: (v) => formatPercent(v ?? null),
  },
]

export const memSeries = (): ChartSeries[] => [
  {
    key: 'memory_usage_percent',
    label: 'Memory %',
    color: 'var(--series-mem)',
    format: (v) => formatPercent(v ?? null),
  },
]

export const netSeries = (): ChartSeries[] => [
  {
    key: 'rx_bytes_per_second',
    label: 'RX',
    color: 'var(--series-rx)',
    format: (v) => formatRate(v ?? null),
  },
  {
    key: 'tx_bytes_per_second',
    label: 'TX',
    color: 'var(--series-tx)',
    format: (v) => formatRate(v ?? null),
  },
]
