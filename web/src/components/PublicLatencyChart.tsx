// Multi-target latency chart for the public node detail page.
// Modeled on MetricChart's uPlot handling (canvas probe for jsdom, resize
// observer, CSS-var axis colors) but takes N dynamic series with independent
// timestamps: data is aligned onto the union of all series' timestamps, with
// nulls for missing/failed probes so uPlot renders visible gaps.
import { useEffect, useMemo, useRef } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { formatDateTime } from '../lib/format'
import type { PublicLatencySeries } from '../api/publicTypes'

// Fixed palette (not brand-derived): distinct, legible on light and dark.
export const LATENCY_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6']

type Props = {
  series: PublicLatencySeries[]
}

export function buildAlignedData(series: PublicLatencySeries[]): uPlot.AlignedData {
  const tsSet = new Set<number>()
  const perSeries = series.map((s) => {
    const m = new Map<number, number | null>()
    for (const p of s.points) {
      const t = Math.floor(Date.parse(p.ts) / 1000)
      if (!Number.isFinite(t)) continue
      tsSet.add(t)
      m.set(t, typeof p.rtt_ms === 'number' && Number.isFinite(p.rtt_ms) ? p.rtt_ms : null)
    }
    return m
  })
  const xs = Array.from(tsSet).sort((a, b) => a - b)
  const ys = perSeries.map((m) => xs.map((t) => (m.has(t) ? (m.get(t) as number | null) : null)))
  return [xs, ...ys] as uPlot.AlignedData
}

function fmtMs(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? '—' : `${v.toFixed(1)} ms`
}

export function PublicLatencyChart({ series }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const plotRef = useRef<uPlot | null>(null)
  const tooltipRef = useRef<HTMLDivElement | null>(null)

  const data = useMemo(() => buildAlignedData(series), [series])
  const labels = useMemo(() => series.map((s) => s.label), [series])

  useEffect(() => {
    const el = hostRef.current
    if (!el || data[0].length === 0) {
      plotRef.current?.destroy()
      plotRef.current = null
      return
    }

    // jsdom (and some test envs) lack canvas — skip chart mount silently.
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
          size: 56,
          values: (_u, ticks) => ticks.map((v) => `${v} ms`),
        },
      ],
      series: [
        {},
        ...labels.map((label, i) => ({
          label,
          stroke: LATENCY_COLORS[i % LATENCY_COLORS.length],
          width: 2,
          spanGaps: false,
          points: { show: false },
          value: (_u: uPlot, v: number | null) => fmtMs(v),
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
            const tip = tooltipRef.current
            tip.style.display = 'block'
            // Build with textContent (labels are admin-authored but rendered on the
            // public page — never trust them as HTML).
            tip.replaceChildren()
            const head = document.createElement('div')
            head.textContent = formatDateTime(new Date(ts * 1000).toISOString())
            tip.appendChild(head)
            labels.forEach((label, i) => {
              const v = u.data[i + 1][idx] as number | null
              const line = document.createElement('div')
              line.textContent = `${label}: ${fmtMs(v)}`
              tip.appendChild(line)
            })
            tip.style.left = `${(u.cursor.left ?? 0) + 12}px`
            tip.style.top = `${(u.cursor.top ?? 0) + 12}px`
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
  }, [data, labels])

  return <div ref={hostRef} className="chart-host" role="img" aria-label="延迟图表" />
}

function getCss(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888'
}
