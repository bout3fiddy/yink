// What stands in Yink's own kinds of shapes as text: questions to a feed, scripts, sketches and
// live components, as an agent writes them by what `yink whiteboard-edit --help` and
// `yink feed-query --help` say.

import type { PlotForm, WidgetKind } from '../../shared/data_feed'

// The feed every run has (`agents/install.ts`): what was spent, on what and on which day.
export const feed = 'spending'
// What a person chose on their screen narrows most of these.
const where = "WHERE coalesce(:day, '') IN ('', day) ORDER BY rowid LIMIT 40"
const taps = "'day' AS set_key, day AS set_val"
const goes = `${taps}, 'more' AS go_view`
const from = `FROM spent ${where}`
const tone = "CASE rowid % 3 WHEN 0 THEN 'rose' WHEN 1 THEN 'green' ELSE 'blue' END AS tone"
const state = "CASE rowid % 4 WHEN 0 THEN 'fail' WHEN 1 THEN 'done' WHEN 2 THEN 'now' " +
  "ELSE 'wait' END"

export const widget_rows: { readonly [Kind in Exclude<WidgetKind, 'plot'>]: readonly string[] } = {
  header: [`SELECT 'Spent ' || count(*) AS title, coalesce(:day, 'all days') AS subtitle, ` +
    `'green' ` +
    'AS tone, 1 AS mono FROM spent', "SELECT 'So far' AS title, 1 AS compact"],
  callout: [`SELECT what AS text, day AS sub, ${tone}, 'Look' AS action_label, ${goes} ${from}`],
  metrics: [`SELECT usd AS value, what AS label, ${goes} ${from}`,
    'SELECT count(*) AS value, day AS label FROM spent GROUP BY day'],
  meters: [`SELECT what AS label, usd AS value_text, usd / 20 AS ratio, ${tone} ${from}`],
  list: [`SELECT rowid AS id, what AS label, day AS sub, usd AS meta, '•' AS mark, ${tone}, ` +
    `usd > 10 AS compact, usd IS NULL AS disabled, day AS select_val, ${taps} ${from}`],
  detail: [`SELECT day AS kicker, what AS title, 'One' || char(10) || what AS body, ${tone}, ` +
    `usd / 20 AS ratio, usd AS foot_bar, 'So far' AS foot_note ${from}`],
  bars: ['SELECT day AS label, sum(usd) AS total, max(usd) AS active FROM spent GROUP BY day'],
  table: [`SELECT what AS label, 1 AS count, usd / 20 AS ratio, usd || '%' AS pct, day AS col1, ` +
    `usd AS col2 ${from}`],
  dials: [`SELECT what AS label, usd AS value_text, usd / 20 AS ratio, day AS sub, ${tone}, ` +
    `(rowid % 3) * 4 AS steps ${from}`],
  track: [`SELECT what AS label, ${state} AS state, day AS note, 1767000000000 AS since_ms ${from}`,
    `SELECT what AS label, ${state} AS state, day AS lane, day AS lane_label, usd AS lane_sub, ` +
    `${taps} FROM spent ORDER BY day, rowid LIMIT 40`],
  code: ["SELECT rowid AS n, 'const ' || what || ' = ' || usd AS text, CASE rowid % 5 WHEN 0 " +
    `THEN 'add' WHEN 1 THEN 'cut' WHEN 2 THEN 'mark' WHEN 3 THEN 'gap' ELSE 'file' END AS tone ` +
    from],
  leaf: ["SELECT 'leaf' AS kind, 'notes.ts' AS label, 90 AS lines, 0 AS line, 'test' AS mood, " +
    "'' AS look UNION ALL SELECT CASE rowid % 3 WHEN 0 THEN 'part' WHEN 1 THEN 'mark' ELSE " +
    "'near' END, what, 12, rowid * 7, '', 'bitten' FROM spent LIMIT 40"],
}

export const plot_rows: { readonly [Form in PlotForm]: readonly string[] } = {
  line: [`SELECT rowid AS x, usd AS y, 'spent' AS series, ${tone}, what AS end ${from}`,
    `SELECT rowid AS x, usd AS y, 'Upper' AS series FROM spent UNION ALL ` +
    `SELECT rowid, usd / 2, 'Lower' FROM spent`],
  scatter: [`SELECT rowid AS x, usd AS y, what AS label, day AS sub, ${tone}, ` +
    `rowid % 2 AS hollow, ` +
    `usd AS size, 1 AS named, 'Look' AS action_label, ${goes} ${from}`],
  columns: [`SELECT day AS x, usd AS y, what AS series, ${tone}, ${taps} ${from}`],
  heat: [`SELECT day AS x, what AS y, usd / 20 AS value, usd AS label, 'week' AS x_group ${from}`],
  spans: ['SELECT 1767000000000 + rowid * 3600000 AS x, 1767005400000 + rowid * 3600000 AS x2, ' +
    `what AS label, day AS sub, ${tone}, rowid % 2 AS now, ${taps} ${from}`],
}

export const stone_rows = [`SELECT what AS label, usd AS sub, usd / 20 AS heat, rowid % 2 AS now ` +
  from, 'SELECT day AS label, 1 AS muted FROM spent']

export const choices_sql = 'SELECT DISTINCT day AS value, day AS label, 0 AS disabled FROM spent'

// Each does one or two of the things a script can (`script_api` in src/shared/board_script.ts).
// The parts it is about are found by the names in their meta.
const named = (name: string) => `shapes.find((s) => s.meta.name === '${name}')`
export const scripts: readonly string[] = [
  `let taps = 0
board.on('tap', ({ id }) => {
  taps += 1
  board.label(id, 'tapped ' + taps)
  board.tone({ hz: 220 * taps, for: 0.1 })
  if (taps > 3) board.end()
})`,
  `let knob = null
board.on('scene', (shapes) => {
  knob = ${named('one')}
  if (knob) board.grab(knob.id)
})
board.on('drag', async ({ id, phase, x, y }) => {
  board.pose({ id, x, y, rotation: 0.1, scale: 1.2, opacity: 0.8 })
  if (phase === 'end') await board.edit({ update: [{ id, x, y }] })
  if (phase !== 'move') board.pose({ id })
})`,
  `let shapes = []
let hidden = false
board.on('scene', (all) => { shapes = all })
setInterval(() => {
  const two = ${named('two')}
  if (!two) return
  hidden = !hidden
  if (hidden) board.hide(two.id)
  else board.show(two.id)
}, 700)
board.on('tap', ({ id }) => {
  board.look(shapes.filter((s) => s.shown).slice(0, 9).map((s) => s.id))
  board.hush()
  board.label(id, null)
})`,
  `let shapes = []
board.on('scene', (all) => { shapes = all })
board.on('tap', async ({ id }) => {
  board.choose('topic', 'b')
  const one = ${named('one')}
  const done = await board.edit({
    update: one ? [{ id: one.id, text: 'said', props: { color: 'blue' } }] : [],
    add: [{ type: 'note', x: 20, y: 20, text: 'new' }],
  })
  board.label(id, done.ok ? 'kept' : done.reason)
})`,
  `board.on('scene', () => { throw new Error('it does not work') })`,
]

export type SketchText = {
  readonly action: string
  readonly source: string
  readonly roles: Readonly<Record<string, readonly string[]>>
  readonly controls: readonly string[]
  readonly starts?: readonly string[]
  readonly writable?: readonly string[]
  readonly gather?: Readonly<Record<string, string>>
}

export const sketches: readonly SketchText[] = [
  {
    action: 'Slide', roles: { knob: ['one'], track: ['two'] }, controls: ['knob'],
    source: `let track = null
board.on('scene', (parts) => { track = parts.find((p) => p.role === 'track') })
board.on('drag', ({ id, phase, x, y }) => {
  board.pose({ id, x })
  board.label(id, phase + ' ' + Math.round(x))
  board.paths([{ points: [{ x: 0, y: 0 }, { x, y }], color: 'rose', width: 'thin' }])
})
board.on('tap', ({ id }) => board.pose({ id }))`,
  }, {
    action: 'Play', roles: { key: ['one', 'two'], paper: ['three'] }, controls: ['key', 'ink'],
    starts: ['key'], gather: { ink: 'paper' },
    source: `let marks = []
board.on('scene', (parts) => {
  marks = parts.filter((p) => p.role === 'ink')
  board.paths(marks.slice(0, 9).map((m) => [{ x: 0, y: 0 }, { x: m.bounds.cx, y: m.bounds.cy }]))
})
board.on('tap', ({ id, role, x }) => {
  board.tone({ hz: 200 + Math.abs(x) % 900, for: 0.2, wave: 'triangle' })
  board.label(id, role + ' ' + marks.length)
})
const beat = setInterval(() => board.tone({ hz: 300, for: 0.05, gain: 0.2 }), 500)
setTimeout(() => { clearInterval(beat); board.hush() }, 9000)`,
  }, {
    action: 'Tidy', roles: { piece: ['one', 'two'] }, controls: ['piece'], writable: ['piece'],
    source: `let pieces = []
board.on('scene', (parts) => { pieces = parts })
board.on('tap', async ({ id }) => {
  const done = await board.edit({
    update: pieces.map((p, at) => ({ id: p.id, x: at * 160, y: 0, rotation: 0 })),
  })
  if (!done.ok) board.label(id, done.reason)
  else board.end()
})`,
  },
]

export const components: readonly { readonly name: string; readonly source: string }[] = [
  { name: 'Counter.tsx', source: `import { useState } from 'react'
export default function Counter({ data, onEvent }: { data: any; onEvent: any }) {
  const [count, set_count] = useState<number>(data.from ?? 0)
  const more = () => { set_count(count + 1); onEvent('count', count + 1) }
  return <main><h1>{data.title}</h1><button onClick={more}>Count {count}</button></main>
}` },
  { name: 'list.jsx', source: `<ul>{[1, 2, 3].map((n) => <li key={n}>Line {n}</li>)}</ul>` },
  { name: 'broken.js', source: 'export default () => { throw new Error("no") }' },
  { name: 'unread.ts', source: 'export default function (' },
]
