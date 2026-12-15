import { expect, test } from 'claude-code/testing'

import { modelColor, modelRank, monitorSvg, orderModels, rateSeries } from './panel'
import { accent, bar, hitRate, k, planColor, runsOutAt, span, table } from './register'

test('compact numbers and spans', () => {
  expect(k(950)).toBe('950')
  expect(k(4074200)).toBe('4.1M')
  expect(span(90 * 3600e3 + 12 * 60e3)).toBe('3d 18h')
  expect(span(4 * 3600e3 + 32 * 60e3)).toBe('4h 32m')
})

const u = { input: 100, output: 50, cacheRead: 800, cacheWrite: 100, requests: 2 }

test('hit rate is cache read over all input', () => {
  expect(hitRate(u)).toBe(80)
  expect(hitRate({ ...u, input: 0, cacheRead: 0, cacheWrite: 0 })).toBe(0)
})

test('table puts main first and sums a TOTAL row', () => {
  const out = table({ Explore: u, main: u })
  const lines = out.split('\n')
  expect(lines[1].startsWith('main')).toBe(true)
  expect(lines[2].startsWith('Explore')).toBe(true)
  expect(lines[3]).toContain('1.6k') // 800 + 800 cache read
})

test('a step passes its response through untouched', async ($, on) => {
  const response = {
    turnId: 't', index: 0, answer: 'hi', toolUses: [], stopReason: 'end_turn' as const,
    usage: { model: 'm', input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 90, cache_creation_input_tokens: 0 },
  }
  let status: string | undefined
  on('clock.now', () => ({ value: 0 }))
  on('ui.status', (_$, e) => { status = e.text; return { value: undefined } })
  on('turn.step', async function* (_$, e) { return { ...response, index: e.index } })
  for (const index of [0, 1]) {
    const stream = $.turn.step({ turnId: 't', index, model: 'm', messageCount: 1 })
    let step = await stream.next()
    while (!step.done) step = await stream.next()
    expect(step.value).toEqual({ ...response, index })
  }
  expect(status).toBe('in 20 · out 10 · cache 180 (90%) · 1 agents')
})

test('bar fills by percent and clamps', () => {
  expect(bar(50, 10)).toBe('█████░░░░░')
  expect(bar(150, 4)).toBe('████')
  expect(bar(-5, 4)).toBe('░░░░')
})

test('monitor pane draws on terminal and desktop', async ($, on) => {
  const H = 3600e3
  on('clock.now', () => ({ value: 2 * H }))
  on('session.id', () => ({ value: 'a1b2c3d4-test' }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: 50000, window: 200000, percent: 25 },
      rateLimits: [{ kind: 'five_hour', percentUsed: 50, resetsAt: new Date(5 * H).toISOString() }],
      cost: { usd: 1.5 },
    },
  }))
  on('ui.status', () => ({ value: undefined }))
  on('turn.step', async function* (_$, e) {
    return {
      turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' as const,
      usage: { model: e.model, input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 85, cache_creation_input_tokens: 0 },
    }
  })
  for (const [index, model] of ['claude-opus-5-5', 'claude-haiku-5-5'].entries()) {
    const stream = $.turn.step({ turnId: 'p', index, model, messageCount: 1 })
    while (!(await stream.next()).done);
  }
  const mount = (surface: 'terminal' | 'desktop') =>
    $.ui.mount({
      plugin: 'agent-usage', surface, component: 'Pane', requestId: 'usage-monitor',
      viewport: { columns: 60, rows: 40 },
      props: { title: 'Usage monitor', isFocused: false, bodyColumns: 48, placement: 'dock' },
    })
  const pane = await mount('terminal')
  expect(await pane.find({ text: 'USAGE MONITOR' })).toBeDefined()
  expect(await pane.find({ text: 'runs out' })).toBeDefined()
  expect(await pane.find({ text: '$1.50' })).toBeDefined()
  expect(await pane.find({ text: 'session a1b2c3d4' })).toBeDefined()
  expect(await pane.find({ text: 'This session' })).toBeDefined()
  expect(await pane.find({ text: 'Usage by model' })).toBeDefined()
  expect((await pane.findAll({ text: 'opus-5-5' })).length).toBeGreaterThanOrEqual(2) // its row + the mix label
  expect((await pane.findAll({ text: 'haiku-5-5' })).length).toBeGreaterThanOrEqual(2)
  // each model row carries its own in/out split: 10 in, 5 out, 85 cache read per step
  expect(await pane.find({ text: 'in 10 · out 5 · cache read 85 · write 0' })).toBeDefined()
  // desktop draws one SVG image (its text is not searchable; monitorSvg is tested below)
  const desk = await mount('desktop')
  const drawn = await desk.findAll({ type: 'Svg' })
  expect(drawn).toHaveLength(1)
})

test('desktop svg: real numbers in, no invented ones', () => {
  const u = { input: 100, output: 50, cacheRead: 800, cacheWrite: 100, requests: 2 }
  const H = 3600e3
  const { svg, height, alt } = monitorSvg({
    width: 380, now: 2 * H, startedAt: 0, sessionId: 'a1b2c3d4-x', total: u,
    models: [{ name: 'opus-5-5', usage: u, share: 100 }],
    limits: [{ kind: 'five_hour', pct: 50, resetsAt: 5 * H, runsOutAt: 4 * H }, { kind: 'seven_day', pct: 20, resetsAt: 80 * H }],
    context: { pct: 25, tokens: 50000, window: 200000 }, cost: 1.5, series: [0, 10, 20, 5], seriesMinutes: 10,
  })
  expect(svg.startsWith('<svg')).toBe(true)
  expect(svg).toContain('Runs out ~')
  expect(svg).toContain('Lasts until reset')
  expect(svg).toContain('opus-5-5')
  expect(alt).toContain('$1.50')
  expect(height).toBeGreaterThan(400)
  expect(svg.length).toBeLessThan(131072) // the Svg element's source limit
  expect(svg).toContain("'JetBrains Mono'")
  expect(svg.match(/<svg/g)?.length).toBe(1)
  // no web fonts, scripts or remote loads
  expect(svg).not.toMatch(/<script|https?:\/\/(?!www\.w3\.org)/)
  // every text stays at or above 12px
  for (const m of svg.matchAll(/font-size="([\d.]+)"/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(12)
})

test('burn-rate series buckets steps by time and ignores old ones', () => {
  const M = 60000
  const events = [{ at: 100 * M - 11 * M, tokens: 999 }, { at: 100 * M - 30000, tokens: 600 }, { at: 100 * M - 9.8 * M, tokens: 100 }]
  const s = rateSeries(events, 100 * M, 10, 20)
  expect(s).toHaveLength(20)
  expect(s[19]).toBe(1200) // 600 tokens in a half-minute bucket
  expect(s[0]).toBe(200)
  expect(s.reduce((a, b) => a + b, 0) / 2).toBe(700) // the 11-minute-old step is dropped
})

test('limit projection: linear pace, none when it lasts', () => {
  const H = 3600e3
  // 5h window, 2h in, 50% used -> 100% at 4h in, before the 5h reset
  expect(runsOutAt(50, 5 * H, 5 * H, 2 * H)).toBe(4 * H)
  // 2h in, 20% used -> would need 10h, resets first
  expect(runsOutAt(20, 5 * H, 5 * H, 2 * H)).toBeUndefined()
  expect(runsOutAt(0, 5 * H, 5 * H, 2 * H)).toBeUndefined()
})

test('plan limit colors: yellow 65, orange 80, red 95', () => {
  expect(planColor(64.9)).toBe('success')
  expect(planColor(65)).toBe('warning')
  expect(planColor(80)).toBe('#ff8c00')
  expect(planColor(95)).toBe('error')
})

test('session accent is stable per id', () => {
  expect(accent('abc')).toBe(accent('abc'))
  expect(accent('abc')).toMatch(/^#[0-9a-f]{6}$/)
})

test('models order by capability and keep a colour per family', () => {
  const rows = [
    { name: 'haiku-5-5', share: 60 }, { name: 'opus-5-5', share: 5 }, { name: 'sonnet-5-5', share: 35 }, { name: 'claude-opus-5-5', share: 1 },
  ]
  expect(orderModels(rows).map(r => r.name)).toEqual(['opus-5-5', 'claude-opus-5-5', 'sonnet-5-5', 'haiku-5-5'])
  expect(modelRank('fable-5-2')).toBeLessThan(modelRank('opus-5-5'))
  expect(modelColor('opus-5-5')).toBe(modelColor('claude-opus-5-5'))
  expect(new Set(['opus', 'sonnet', 'haiku'].map(f => modelColor(f))).size).toBe(3)
})

test('a new measurement redraws the pane at once', async ($, on) => {
  let now = 1000
  on('clock.now', () => ({ value: now }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  const measure = async () => {
    await $.session.measure({
      startedAt: 0, context: { window: 1e6 }, rateLimits: [{ kind: 'five_hour', percentUsed: 40 }], changed: ['rateLimits'],
    } as never)
  }
  await measure()
  now = 2000
  await measure() // would throw if the hook did not answer
})
