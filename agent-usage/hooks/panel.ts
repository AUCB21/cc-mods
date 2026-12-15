// Desktop drawing of the usage monitor: one SVG, built from real session numbers only.
// Pure on purpose: no engine calls, so it can be tested with plain objects.
import type { Usage } from '../types'

export type Limit = { kind: string; pct: number; resetsAt?: number; runsOutAt?: number }
export type ModelRow = { name: string; usage: Usage; share: number }
export type Snap = {
  width: number
  now: number
  startedAt: number
  sessionId: string
  total: Usage
  models: ModelRow[]
  limits: Limit[]
  context?: { pct: number; tokens: number; window: number }
  cost?: number
  series: number[] // tokens/min per bucket, oldest first
  seriesMinutes: number
}

// The first name in each stack is the original design's font; the rest is what the system has.
const FONT = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif"
const MONO = "'JetBrains Mono',ui-monospace,'Cascadia Mono',Consolas,monospace"
const DISP = "'Space Grotesk',Inter,-apple-system,'Segoe UI',sans-serif"
const P = 16
const GAP = 10

const BG = '#12151c'
const BLUE = '#3cd6e6' // five hour: cyan
const AMBER = '#ffb43d'
const ORANGE = '#ff8a3d'
const GREEN = '#34d399'
const TEAL = '#ffe14d' // context: yellow
const VIOLET = '#e879f9' // seven day: magenta
const RED = '#ff5d57'
// Each limit keeps its own colour (cyan, magenta, yellow, green) and the models theirs (indigo, orange, lime), so no two bars look alike.
// Models: by capability, top first. Opus indigo, Sonnet orange, Haiku lime; anything else gets a spare colour.
const FAMILIES = ['fable', 'mythos', 'opus', 'sonnet', 'haiku'] as const
const FAMILY_COLORS: Record<string, string> = { fable: '#b794ff', mythos: '#b794ff', opus: '#6c7bff', sonnet: '#ff9a3d', haiku: '#9be15d' }
const SPARE_COLORS = ['#ff7ab6', '#ffd34d', '#38d9e0']
export const modelRank = (name: string) => {
  const i = FAMILIES.findIndex(f => name.toLowerCase().includes(f))
  return i === -1 ? FAMILIES.length : i === 1 ? 0 : i // mythos ranks with fable
}
export const modelColor = (name: string, spare = 0) => {
  const f = FAMILIES.find(f => name.toLowerCase().includes(f))
  return f ? FAMILY_COLORS[f] : SPARE_COLORS[spare % SPARE_COLORS.length]
}
// Capability first, then bigger use first; spare colours follow that order.
export const orderModels = <T extends { name: string; share: number }>(rows: T[]) =>
  [...rows].sort((a, b) => modelRank(a.name) - modelRank(b.name) || b.share - a.share)
// A bar keeps its own colour until it gets close to the limit.
const warnColor = (pct: number, base: string) => (pct >= 95 ? RED : pct >= 80 ? ORANGE : base)
const LIMIT_COLORS: Record<string, string> = { five_hour: BLUE, seven_day: VIOLET }
const title = (s: string) => s.replace('_', ' ').replace(/^./, c => c.toUpperCase())

// Drawn as an image, the SVG sees the OS colour scheme, not the app's: so one fixed dark theme with strong contrast.
const CSS = `<style>
.t{fill:#f5f7fb}.s{fill:#c8cedb}.m{fill:#9ca6b8}.tile{fill:#1d222d}.trk{fill:#343c4b}
.live{animation:p 1.6s ease-in-out infinite}@keyframes p{50%{opacity:.3}}
@media (prefers-reduced-motion: reduce){.live{animation:none}}
</style>`

const xml = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)

export const compact = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n)}`

const hhmm = (ms: number) => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
const when = (ms: number, now: number) =>
  (ms - now > 864e5 ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(ms).getDay()] + ' ' : '') + hhmm(ms)
const span = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60000))
  if (m >= 1440) return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`
}

const hitRate = (u: Usage) => {
  const all = u.input + u.cacheRead + u.cacheWrite
  return all ? Math.round((u.cacheRead / all) * 100) : 0
}
const sum = (u: Usage) => u.input + u.output + u.cacheRead + u.cacheWrite

// Plan limits: green, amber at 65, orange at 80, red at 95.
export const levelColor = (pct: number) => (pct >= 95 ? RED : pct >= 80 ? ORANGE : pct >= 65 ? AMBER : GREEN)

// Rough advance of UI text, in em; enough to keep a line inside its slot.
const fit = (s: string, size: number, maxW: number) => {
  const max = Math.max(4, Math.floor(maxW / (size * 0.55)))
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

const text = (
  x: number,
  y: number,
  s: string,
  o: { size?: number; weight?: number; cls?: string; fill?: string; anchor?: 'end' | 'middle'; mono?: boolean; disp?: boolean } = {},
) =>
  `<text x="${x}" y="${y}" font-family="${o.mono ? MONO : o.disp ? DISP : FONT}" font-size="${o.size ?? 12}" font-weight="${o.weight ?? 400}"` +
  `${o.cls ? ` class="${o.cls}"` : ''}${o.fill ? ` fill="${o.fill}"` : ''}${o.anchor ? ` text-anchor="${o.anchor}"` : ''}` +
  ` font-variant-numeric="tabular-nums">${xml(s)}</text>`

const gradient = (id: string, c: string) =>
  `<linearGradient id="${id}" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="${c}" stop-opacity=".7"/><stop offset="1" stop-color="${c}"/></linearGradient>`

// A track with a gradient fill; a nonzero value never draws thinner than its own height.
const bar = (id: string, x: number, y: number, w: number, h: number, pct: number, c: string) => {
  const fill = pct > 0 ? Math.min(w, Math.max(h, (w * Math.min(100, pct)) / 100)) : 0
  return (
    `<defs>${gradient(id, c)}</defs><rect class="trk" x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}"/>` +
    (fill ? `<rect x="${x}" y="${y}" width="${fill.toFixed(1)}" height="${h}" rx="${h / 2}" fill="url(#${id})"/>` : '')
  )
}

const tile = (x: number, y: number, w: number, h: number) =>
  `<rect class="tile" x="${x}" y="${y}" width="${w}" height="${h}" rx="10"/>`

const sparkline = (id: string, x: number, y: number, w: number, h: number, series: number[], c: string) => {
  if (series.length < 2) return ''
  const max = Math.max(1, ...series)
  const pt = (v: number, i: number) =>
    `${(x + (i / (series.length - 1)) * w).toFixed(1)},${(y + h - (v / max) * (h - 2) - 1).toFixed(1)}`
  const line = series.map((v, i) => (i ? 'L' : 'M') + pt(v, i)).join(' ')
  return (
    `<defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${c}" stop-opacity=".35"/>` +
    `<stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs>` +
    `<path d="${line} L${x + w},${y + h} L${x},${y + h} Z" fill="url(#${id})"/>` +
    `<path d="${line}" fill="none" stroke="${c}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>`
  )
}

const ring = (cx: number, cy: number, r: number, pct: number, c: string) => {
  const circ = 2 * Math.PI * r
  const filled = (Math.min(100, Math.max(0, pct)) / 100) * circ
  return (
    `<defs>${gradient('ringg', c)}</defs>` +
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${c}" stroke-opacity=".25" stroke-width="9"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="url(#ringg)" stroke-width="9" stroke-linecap="round"` +
    ` stroke-dasharray="${filled.toFixed(1)} ${circ.toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"/>`
  )
}

const heading = (y: number, W: number, title: string, caption?: string) =>
  text(P, y + 15, title, { size: 16, weight: 600, cls: 't', disp: true }) +
  (caption ? text(W - P, y + 15, caption, { size: 12, cls: 'm', anchor: 'end' }) : '')

export const monitorSvg = (d: Snap): { svg: string; height: number; alt: string } => {
  const W = d.width
  const inner = W - P * 2
  const mins = Math.max(1, (d.now - d.startedAt) / 60000)
  const total = sum(d.total)
  const burn = Math.round(total / mins)
  const hit = hitRate(d.total)
  const models = orderModels(d.models)
  let spare = 0
  const colors = models.map(m => modelColor(m.name, modelRank(m.name) > 3 ? spare++ : 0))
  const five = d.limits.find(l => l.kind === 'five_hour')
  const hero = five ?? (d.context ? { kind: 'context', pct: d.context.pct, resetsAt: undefined } : undefined)
  let body = ''
  let y = 0

  // Header: title, totals, and the main gauge.
  const cx = W - P - 40
  body += text(P, 38, 'Usage monitor', { size: 23, weight: 600, cls: 't', disp: true })
  body += text(P, 63, `Σ ${compact(total)} tokens this session`, { size: 14, cls: 's' })
  body += `<circle class="live" cx="${P + 5}" cy="84" r="3.5" fill="${GREEN}"/>`
  body += text(P + 16, 89, `Live · ${hhmm(d.now)} · up ${span(d.now - d.startedAt)}`, { size: 12.5, cls: 'm' })
  if (hero) {
    body += ring(cx, 56, 31, hero.pct, warnColor(hero.pct, LIMIT_COLORS[hero.kind] ?? TEAL))
    body += text(cx, 62, `${hero.pct.toFixed(0)}%`, { size: 17, weight: 700, cls: 't', anchor: 'middle', mono: true })
    body += text(cx, 108, hero.kind === 'five_hour' ? '5-hour limit' : title(hero.kind), { size: 12.5, cls: 'm', anchor: 'middle' })
  }
  y = 124

  // Key figures, two by two.
  const tw = (inner - GAP) / 2
  const th = 104
  const tiles: [string, string, string, string?][] = [
    ['This session', compact(total), ' tok', `In ${compact(d.total.input)} · out ${compact(d.total.output)}`],
    ['Burn rate', compact(burn), ' tok/min'],
    ['Est. cost', d.cost !== undefined ? `$${d.cost.toFixed(2)}` : '–', '', d.cost !== undefined ? `$${(d.cost / mins).toFixed(4)}/min` : 'No cost data'],
    ['Cache hit', `${hit}%`, '', `${compact(d.total.cacheRead)} read`],
  ]
  tiles.forEach(([label, value, unit, sub], i) => {
    const x = P + (i % 2) * (tw + GAP)
    const ty = y + Math.floor(i / 2) * (th + GAP)
    body += tile(x, ty, tw, th)
    body += text(x + 14, ty + 24, label, { size: 12.5, cls: 'm' })
    body +=
      `<text x="${x + 14}" y="${ty + 54}" font-family="${MONO}" font-size="26" font-weight="700" class="t">${xml(value)}` +
      (unit ? `<tspan font-family="${FONT}" font-size="13" font-weight="400" class="m">${xml(unit)}</tspan>` : '') +
      '</text>'
    if (label === 'Burn rate') {
      body += sparkline('spk', x + 14, ty + 62, tw - 28, 22, d.series, AMBER)
      body += text(x + 14, ty + 98, `Last ${d.seriesMinutes} min`, { size: 12, cls: 'm' })
    } else if (label === 'Cache hit') {
      body += bar('bar-hit', x + 14, ty + 66, tw - 28, 7, hit, GREEN)
      body += text(x + 14, ty + 92, fit(sub ?? '', 12.5, tw - 28), { size: 12.5, cls: 's' })
    } else if (sub) {
      body += text(x + 14, ty + 82, fit(sub, 12.5, tw - 28), { size: 12.5, cls: 's' })
    }
  })
  y += 2 * th + GAP + 26

  // Plan limits and context.
  body += heading(y, W, 'Plan limits', 'Live quota')
  y += 34
  const meters: { id: string; label: string; pct: number; sub: string; color: string }[] = d.limits.map(l => ({
    id: `m-${l.kind}`,
    label: title(l.kind),
    pct: l.pct,
    sub: l.resetsAt ? `Resets ${when(l.resetsAt, d.now)} · ${span(l.resetsAt - d.now)} left` : '',
    color: warnColor(l.pct, LIMIT_COLORS[l.kind] ?? VIOLET),
  }))
  if (d.context)
    meters.push({
      id: 'm-ctx',
      label: 'Context',
      pct: d.context.pct,
      sub: `${compact(d.context.tokens)} of ${compact(d.context.window)} tokens`,
      color: warnColor(d.context.pct, TEAL),
    })
  if (!meters.length) {
    body += text(P, y + 14, 'No limit data yet.', { size: 13, cls: 'm' })
    y += 30
  }
  for (const m of meters) {
    body += text(P, y + 15, m.label, { size: 15, weight: 600, cls: 't' })
    body += text(W - P, y + 15, `${m.pct.toFixed(1)}%`, { size: 17, weight: 700, anchor: 'end', fill: m.color, mono: true })
    body += text(P, y + 35, fit(m.sub, 12.5, inner), { size: 12.5, cls: 's' })
    body += bar(m.id, P, y + 44, inner, 10, m.pct, m.color)
    y += 68
  }
  y += 8

  // Usage by model.
  body += heading(y, W, 'Usage by model', `${models.length} model${models.length === 1 ? '' : 's'}`)
  y += 34
  if (!models.length) {
    body += text(P, y + 14, 'No model requests yet.', { size: 13, cls: 'm' })
    y += 30
  }
  models.forEach((m, i) => {
    const c = colors[i]
    const u = m.usage
    body += `<rect x="${P}" y="${y + 4}" width="10" height="10" rx="2" fill="${c}" transform="rotate(45 ${P + 5} ${y + 9})"/>`
    body += text(P + 20, y + 15, m.name, { size: 15, weight: 700, cls: 't', mono: true })
    body += text(W - P, y + 68, `${m.share.toFixed(1)}%`, { size: 22, weight: 700, anchor: 'end', fill: c, mono: true })
    body += text(P, y + 37, fit(`${compact(sum(u))} tok · ${u.requests} req · ${hitRate(u)}% hit`, 12.5, inner), { size: 12.5, cls: 's' })
    body += text(P, y + 55, fit(`In ${compact(u.input)} · out ${compact(u.output)}`, 12.5, inner - 90), { size: 12.5, cls: 'm' })
    body += text(P, y + 72, fit(`Cache read ${compact(u.cacheRead)} · write ${compact(u.cacheWrite)}`, 12.5, inner - 90), { size: 12.5, cls: 'm' })
    body += bar(`m-model-${i}`, P, y + 82, inner, 8, m.share, c)
    y += 106
  })
  if (models.length > 1) {
    body += text(P, y + 12, 'Model mix', { size: 12.5, cls: 'm' })
    let x = P
    models.forEach((m, i) => {
      const w = Math.max(3, (inner * m.share) / 100)
      body += `<rect x="${x.toFixed(1)}" y="${y + 22}" width="${Math.min(w, P + inner - x).toFixed(1)}" height="12" fill="${colors[i]}"/>`
      x += w
    })
    y += 48
  }
  y += 6

  // Predictions from the current pace.
  if (d.limits.length) {
    body += heading(y, W, 'Predictions', 'From current pace')
    y += 34
    for (const l of d.limits) {
      body += tile(P, y, inner, 66)
      const c = l.runsOutAt ? levelColor(Math.max(l.pct, 80)) : GREEN
      body += `<rect x="${P}" y="${y + 12}" width="4" height="42" rx="2" fill="${c}"/>`
      body += text(P + 18, y + 24, title(l.kind), { size: 12.5, cls: 'm' })
      body += text(P + 18, y + 50, l.runsOutAt ? `Runs out ~${when(l.runsOutAt, d.now)}` : 'Lasts until reset', { size: 17, weight: 600, fill: c, disp: true })
      if (l.resetsAt) body += text(W - P - 14, y + 50, fit(`Resets ${when(l.resetsAt, d.now)}`, 12.5, inner / 2), { size: 12.5, cls: 's', anchor: 'end' })
      y += 66 + GAP
    }
  }

  body += text(P, y + 14, fit('Cost is an API list-price estimate, not a bill.', 12, inner), { size: 12, cls: 'm' })
  body += text(P, y + 32, `Session ${d.sessionId.slice(0, 8)} · ${d.total.requests} requests`, { size: 12, cls: 'm' })
  y += 52

  const alt =
    `Usage monitor: ${compact(total)} tokens, cache hit ${hit}%` +
    (d.cost !== undefined ? `, $${d.cost.toFixed(2)}` : '') +
    d.limits.map(l => `, ${l.kind.replace('_', ' ')} ${l.pct.toFixed(0)}%${l.runsOutAt ? ` runs out ~${when(l.runsOutAt, d.now)}` : ''}`).join('')
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${y}" viewBox="0 0 ${W} ${y}">${CSS}` +
    `<rect width="${W}" height="${y}" fill="${BG}"/>${body}</svg>`
  return { svg, height: y, alt }
}

// Tokens per minute in `n` equal buckets over the last `minutes`, oldest first.
// ponytail: built from this run's steps only; a reload starts the chart empty
export const rateSeries = (events: { at: number; tokens: number }[], now: number, minutes = 10, n = 20) => {
  const from = now - minutes * 60000
  const size = (minutes * 60000) / n
  const out = new Array<number>(n).fill(0)
  for (const e of events) {
    if (e.at < from || e.at > now) continue
    out[Math.min(n - 1, Math.floor((e.at - from) / size))] += e.tokens
  }
  return out.map(t => t / (size / 60000))
}
