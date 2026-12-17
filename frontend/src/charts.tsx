import React, { useLayoutEffect, useRef, useState } from 'react'

/* Chart kit for QueryPilot. Plain SVG + HTML, no chart library.
   Colour: one data blue for single series, a neutral gray for the comparison
   series, and the first three validated categorical slots for part-to-whole. */

export const SERIES = ['#257de0', '#f47230', '#00b894']
export const COMPARE = '#b8bcc4'

export type Kind = 'currency' | 'number' | 'percent'

export function kindForKey(key: string): Kind {
  const k = key.toLowerCase()
  if (/rate|pct|percent|share/.test(k)) return 'percent'
  if (/revenue|amount|value|price|cost|sales|total_spend/.test(k)) return 'currency'
  return 'number'
}

export function fmtValue(v: any, kind: Kind, compact = false): string {
  const n = Number(v)
  if (v === null || v === undefined || Number.isNaN(n)) return String(v ?? '—')
  if (kind === 'percent') return compact ? `${+n.toFixed(1)}%` : `${n.toFixed(n < 10 ? 2 : 1)}%`
  if (compact && Math.abs(n) < 1000) return kind === 'currency' ? `$${+n.toFixed(0)}` : `${+n.toFixed(1)}`
  if (compact && Math.abs(n) >= 1000) {
    const [d, s] = Math.abs(n) >= 1e6 ? [1e6, 'M'] : [1e3, 'k']
    const t = (n / d).toFixed(Math.abs(n / d) >= 100 ? 0 : 1).replace(/\.0$/, '')
    return kind === 'currency' ? `$${t}${s}` : `${t}${s}`
  }
  if (kind === 'currency') {
    return `$${n.toLocaleString('en-US', { minimumFractionDigits: Math.abs(n) < 1000 ? 2 : 0, maximumFractionDigits: Math.abs(n) < 1000 ? 2 : 0 })}`
  }
  return Number.isInteger(n) ? n.toLocaleString('en-US') : n.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export function fmtLabel(v: any): string {
  const s = String(v)
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)
  if (!m) return s
  const mon = MON[Number(m[2]) - 1]
  return m[3] === '01' ? `${mon} ${m[1].slice(2)}` : `${mon} ${Number(m[3])}`
}

function niceTicks(max: number, count = 4): number[] {
  if (max <= 0) return [0, 1]
  const raw = max / count
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw
  const top = Math.ceil(max / step) * step
  const out: number[] = []
  for (let t = 0; t <= top + step / 2; t += step) out.push(t)
  return out
}

/** Track a chart's rendered width so SVG units equal CSS pixels and text never scales. */
function useWidth(fallback = 720) {
  const box = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(fallback)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const update = () => { if (el.clientWidth > 0) setW(el.clientWidth) }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return { box, w }
}

/** Map a pointer position over an SVG of width W to the nearest of n evenly spaced slots. */
function useHoverIndex(W: number, padL: number, padR: number, n: number, mode: 'point' | 'band') {
  const ref = useRef<SVGSVGElement>(null)
  const [idx, setIdx] = useState<number | null>(null)
  function onMove(e: React.MouseEvent) {
    const el = ref.current
    if (!el || n === 0) return
    const r = el.getBoundingClientRect()
    const x = ((e.clientX - r.left) / r.width) * W
    const inner = W - padL - padR
    let i: number
    if (mode === 'point') i = Math.round(((x - padL) / inner) * Math.max(n - 1, 1))
    else i = Math.floor(((x - padL) / inner) * n)
    setIdx(Math.min(Math.max(i, 0), n - 1))
  }
  return { ref, idx, onMove, onLeave: () => setIdx(null) }
}

type Series = { name: string; values: (number | null)[]; color: string; dashed?: boolean }

function Tooltip({ leftPct, title, rows }: { leftPct: number; title: string; rows: { name?: string; color?: string; value: string }[] }) {
  const flip = leftPct > 62
  return (
    <div className="viz-tip" style={{ left: `${leftPct}%`, transform: flip ? 'translateX(calc(-100% - 12px))' : 'translateX(12px)' }}>
      <div className="viz-tip-title">{title}</div>
      {rows.map((r, i) => (
        <div className="viz-tip-row" key={i}>
          {r.color && <i style={{ background: r.color }} />}
          {r.name && <span>{r.name}</span>}
          <b>{r.value}</b>
        </div>
      ))}
    </div>
  )
}

export function TrendChart({ labels, series, kind, height = 240 }: { labels: string[]; series: Series[]; kind: Kind; height?: number }) {
  const { box, w: W } = useWidth()
  const H = height, padL = 52, padR = 14, padT = 14, padB = 28
  const n = labels.length
  const hover = useHoverIndex(W, padL, padR, n, 'point')
  const all = series.flatMap((s) => s.values.filter((v): v is number => v != null))
  const ticks = niceTicks(Math.max(...all, 0))
  const top = ticks[ticks.length - 1] || 1
  const x = (i: number) => padL + (i * (W - padL - padR)) / Math.max(n - 1, 1)
  const y = (v: number) => H - padB - (v / top) * (H - padT - padB)
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((W - padL) / 70))))
  const path = (vals: (number | null)[]) => {
    let d = '', pen = false
    vals.forEach((v, i) => {
      if (v == null) { pen = false; return }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)} `
      pen = true
    })
    return d
  }
  const single = series.length === 1
  const h = hover.idx
  return (
    <div className="viz" ref={box}>
      <svg ref={hover.ref} viewBox={`0 0 ${W} ${H}`} className="viz-svg" role="img"
        aria-label={`Line chart of ${series.map((s) => s.name).join(' and ')}`}
        onMouseMove={hover.onMove} onMouseLeave={hover.onLeave}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} className={t === 0 ? 'viz-base' : 'viz-grid'} />
            <text x={padL - 8} y={y(t) + 4} className="viz-axis" textAnchor="end">{fmtValue(t, kind, true)}</text>
          </g>
        ))}
        {labels.map((l, i) => (i === n - 1 || (i % every === 0 && n - 1 - i >= every)) ? (
          <text key={i} x={x(i)} y={H - 8} className="viz-axis" textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}>{fmtLabel(l)}</text>
        ) : null)}
        {single && series[0].values.some((v) => v != null) && (
          <path d={`${path(series[0].values)} L${x(n - 1)},${y(0)} L${x(0)},${y(0)} Z`} fill={series[0].color} opacity="0.07" />
        )}
        {[...series].reverse().map((s) => (
          <path key={s.name} d={path(s.values)} fill="none" stroke={s.color} strokeWidth="2"
            strokeDasharray={s.dashed ? '5 4' : undefined} strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {h != null && (
          <g>
            <line x1={x(h)} x2={x(h)} y1={padT} y2={H - padB} className="viz-cross" />
            {series.map((s) => s.values[h] != null && (
              <circle key={s.name} cx={x(h)} cy={y(s.values[h] as number)} r="4.5" fill={s.color} stroke="#fff" strokeWidth="2" />
            ))}
          </g>
        )}
      </svg>
      {h != null && (
        <Tooltip leftPct={(x(h) / W) * 100} title={fmtLabel(labels[h])}
          rows={series.map((s) => ({ name: single ? undefined : s.name, color: s.color, value: fmtValue(s.values[h], kind) }))} />
      )}
    </div>
  )
}

function topRounded(x: number, y: number, w: number, h: number, r: number): string {
  if (h <= 0) return ''
  const rr = Math.min(r, w / 2, h)
  return `M${x},${y + h} V${y + rr} Q${x},${y} ${x + rr},${y} H${x + w - rr} Q${x + w},${y} ${x + w},${y + rr} V${y + h} Z`
}

export function BarChart({ labels, values, kind, color = SERIES[0], height = 220 }: { labels: string[]; values: number[]; kind: Kind; color?: string; height?: number }) {
  const { box, w: W } = useWidth()
  const H = height, padL = 52, padR = 10, padT = 14, padB = 28
  const n = values.length
  const hover = useHoverIndex(W, padL, padR, n, 'band')
  const ticks = niceTicks(Math.max(...values, 0))
  const top = ticks[ticks.length - 1] || 1
  const band = (W - padL - padR) / Math.max(n, 1)
  const bw = Math.max(Math.min(band - 2, band * 0.7, 46), 2)
  const y = (v: number) => H - padB - (v / top) * (H - padT - padB)
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((W - padL) / 52))))
  const h = hover.idx
  return (
    <div className="viz" ref={box}>
      <svg ref={hover.ref} viewBox={`0 0 ${W} ${H}`} className="viz-svg" role="img" aria-label="Bar chart"
        onMouseMove={hover.onMove} onMouseLeave={hover.onLeave}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} className={t === 0 ? 'viz-base' : 'viz-grid'} />
            <text x={padL - 8} y={y(t) + 4} className="viz-axis" textAnchor="end">{fmtValue(t, kind, true)}</text>
          </g>
        ))}
        {values.map((v, i) => {
          const cx = padL + band * i + band / 2
          return (
            <g key={i}>
              <path d={topRounded(cx - bw / 2, y(v), bw, y(0) - y(v), 3)} fill={color} opacity={h == null || h === i ? 1 : 0.45} />
              {i % every === 0 && (
                <text x={cx} y={H - 8} className="viz-axis" textAnchor="middle">{fmtLabel(labels[i]).slice(0, 12)}</text>
              )}
            </g>
          )
        })}
      </svg>
      {h != null && (
        <Tooltip leftPct={((padL + band * h + band / 2) / W) * 100} title={fmtLabel(labels[h])}
          rows={[{ color, value: fmtValue(values[h], kind) }]} />
      )}
    </div>
  )
}

export function HBarList({ items, kind, color = SERIES[0], showShare = true }: {
  items: { label: string; value: number; sub?: string }[]; kind: Kind; color?: string; showShare?: boolean
}) {
  const max = Math.max(...items.map((i) => i.value), 1)
  const total = items.reduce((a, b) => a + b.value, 0) || 1
  return (
    <div className="hbars">
      {items.map((it) => (
        <div className="hbar" key={it.label} title={`${it.label}: ${fmtValue(it.value, kind)}`}>
          <div className="hbar-top">
            <span className="hbar-label">{it.label}{it.sub && <em>{it.sub}</em>}</span>
            <span className="hbar-value">
              {fmtValue(it.value, kind)}
              {showShare && <small>{((it.value / total) * 100).toFixed(1)}%</small>}
            </span>
          </div>
          <div className="hbar-track"><div style={{ width: `${(it.value / max) * 100}%`, background: color }} /></div>
        </div>
      ))}
    </div>
  )
}

export function StackBar({ items, kind }: { items: { label: string; value: number }[]; kind: Kind }) {
  const total = items.reduce((a, b) => a + b.value, 0) || 1
  return (
    <div>
      <div className="stackbar" role="img" aria-label={items.map((i) => `${i.label} ${((i.value / total) * 100).toFixed(0)}%`).join(', ')}>
        {items.map((it, i) => (
          <div key={it.label} style={{ flex: it.value, background: SERIES[i] || COMPARE }} title={`${it.label}: ${fmtValue(it.value, kind)}`} />
        ))}
      </div>
      <table className="legend-table">
        <tbody>
          {items.map((it, i) => (
            <tr key={it.label}>
              <td><i className="swatch" style={{ background: SERIES[i] || COMPARE }} />{it.label}</td>
              <td className="num">{fmtValue(it.value, kind)}</td>
              <td className="num muted">{((it.value / total) * 100).toFixed(1)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function Sparkline({ values, color = SERIES[0] }: { values: number[]; color?: string }) {
  if (values.length < 2) return null
  const W = 120, H = 32, pad = 3
  const min = Math.min(...values), max = Math.max(...values)
  const span = max - min || 1
  const pts = values.map((v, i) => [pad + (i * (W - pad * 2)) / (values.length - 1), H - pad - ((v - min) / span) * (H - pad * 2)])
  const last = pts[pts.length - 1]
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="spark" aria-hidden="true">
      <polyline points={pts.map((p) => p.join(',')).join(' ')} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={last[0]} cy={last[1]} r="2.5" fill={color} />
    </svg>
  )
}

/** Renders the chart spec the backend attaches to a run. */
export function Chart({ spec }: { spec: any }) {
  if (!spec || spec.type === 'none' || !spec.data?.values?.length) return null
  const values = spec.data.values as any[]
  const keys = Object.keys(values[0])
  const yKey = keys[keys.length - 1]
  const kind = kindForKey(yKey)
  if (spec.type === 'stat') {
    return (
      <div className="stat">
        <div className="stat-value">{fmtValue(values[0][yKey], kind)}</div>
        <div className="stat-label">{yKey.replace(/_/g, ' ')}</div>
      </div>
    )
  }
  const xKey = keys[0]
  const labels = values.map((v) => String(v[xKey]))
  const nums = values.map((v) => Number(v[yKey]) || 0)
  if (spec.type === 'line') {
    return <TrendChart labels={labels} kind={kind} series={[{ name: yKey.replace(/_/g, ' '), values: nums, color: SERIES[0] }]} />
  }
  const longLabels = labels.reduce((a, l) => a + l.length, 0) / labels.length > 9
  if (labels.length > 14 || longLabels) {
    return <HBarList kind={kind} items={labels.map((l, i) => ({ label: l, value: nums[i] }))} />
  }
  return <BarChart labels={labels} values={nums} kind={kind} />
}
