import type { Editor } from 'tldraw'
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { arm_ink, arm_transfer } from './fixtures/rtc_load'
import { dirname, join } from 'node:path'
import { distribution, latency_groups, latency_rows } from './latency'
import {
  frame_gap_probe, picture_traffic, preview_costs, trace_probe,
} from './fixtures/latency_probe'

test('both engines keep the same phase boundaries, repeat and warm visits separate', () => {
  for (const engine of ['chromium', 'webkit']) {
    const output = [
      'unrelated log',
      'real a cellular line first {"sync_ms":8,"opened_ms":23,"message_ms":50,"ready_ms":120}',
      'paired {"picker":"kept first","board":"atlas","first_ms":20,"all_ms":80}',
      'stage {"followed":"ledger","phone_ms":340,"stage_ms":320}',
      'stage {"followed":"ledger","phone_ms":310,"stage_ms":300}',
    ]
    const rows = latency_rows(output.join('\n'), engine, 2)
    expect(rows).toHaveLength(4)
    expect(rows[0]).toMatchObject({
      engine,
      repeat: 2,
      values: { to_open_ms: 15, after_open_ms: 27, to_message_ms: 42, to_paint_ms: 70 },
    })
    expect(rows[1]!.scenario).toBe('paired picker kept first atlas')
    expect(rows[3]!.values.stage_ms).toBe(300)
  }
})

test('the line sweep rejects misordered timing without dropping the other line types', () => {
  const values = { sync_ms: 4, opened_ms: 2, message_ms: 40, ready_ms: 72 }
  for (const speed of [4, 400]) {
    for (const rtt of [0, 70]) {
      const row = 'real ' + speed + 'mbps-' + rtt + 'ms return '
      expect(() => latency_rows(row + JSON.stringify(values), 'webkit', 0)).toThrow('Unordered')
      const valid = row + JSON.stringify({ ...values, opened_ms: 10 })
      expect(latency_rows(valid, 'webkit', 0)[0]!.values.after_open_ms).toBe(30)
    }
  }
})

test('the paired benchmark preserves both screens and each longest pause', () => {
  const values = {
    board: 'dense', phone_ms: 1146, stage_ms: 1463, stage_gap_ms: 894, gap_at_ms: 2250,
  }
  for (const engine of ['chromium', 'webkit']) {
    const line = 'followed ' + JSON.stringify(values)
    const rows = latency_rows(line + '\n' + line, engine, 2)
    expect(rows).toEqual(Array(2).fill({ scenario: 'followed dense', engine, repeat: 2, values }))
  }
})

test('a following desktop splits the same press at its own socket and message', () => {
  const values = {
    followed: 'atlas', phone_ms: 311, stage_ms: 501, stage_sync_ms: 139, stage_message_ms: 200,
  }
  const parse = (data: object) => latency_rows('stage ' + JSON.stringify(data), 'webkit', 1)
  expect(parse(values)[0]?.values).toMatchObject({
    ...values, stage_to_message_ms: 61, stage_to_paint_ms: 301,
  })
  for (const stage_message_ms of [null, 100, 502]) {
    expect(() => parse({ ...values, stage_message_ms })).toThrow()
  }
  expect(() => parse({ ...values, stage_sync_ms: -1 })).toThrow()
})

test('slow CPU reports stay distinct from measurements at full speed', () => {
  const values = { board: 'small', phone_ms: 85, stage_ms: 55, stage_gap_ms: 27, gap_at_ms: -20 }
  const lines = [values, { ...values, cpu_slowdown: 7 }]
    .map((sample) => 'followed ' + JSON.stringify(sample))
  const rows = latency_rows(lines.join('\n'), 'chromium', 1)
  expect(rows.map((one) => one.scenario)).toEqual(['followed small', 'followed small cpu 7x'])
  expect(rows[1]!.values.gap_at_ms).toBe(-20)
})

test('the start and duration describe the same frame through ties and resets', () => {
  const state = { frame_gap_ms: 0 }
  let now = 100
  let next = () => {}
  const globals = {
    window: { boardLatency: state },
    performance: { now: () => now },
    requestAnimationFrame: (frame: () => void) => { next = frame },
  }
  runInNewContext('(' + frame_gap_probe.toString() + ')()', globals)
  for (const ms of [40, 100, 100, 20]) {
    now += ms
    next()
  }
  expect(state).toMatchObject({ frame_gap_ms: 100, frame_gap_start: 140 })
  state.frame_gap_ms = 0
  now += 20
  next()
  expect(state).toMatchObject({ frame_gap_ms: 20, frame_gap_start: 360 })
})

test('a call beginning on a frame boundary belongs only to the new frame', () => {
  let now = 0
  let next = () => {}
  class Canvas {
    getImageData(ms: number) { now += ms }
    drawImage(ms: number) { now += ms }
  }
  type Trace = { read(from: number): object[] }
  const screen: { boardTrace?: Trace } = {}
  const globals = {
    window: screen, CanvasRenderingContext2D: Canvas, XMLSerializer: class {},
    HTMLCanvasElement: class {}, Range: class {}, Element: class {},
    performance: { now: () => now },
    requestAnimationFrame: (frame: () => void) => { next = frame },
  }
  runInNewContext('(' + trace_probe.toString() + ')()', globals)
  const canvas = new Canvas()
  canvas.getImageData(55)
  next()
  canvas.getImageData(51)
  canvas.drawImage(5)
  next()
  canvas.drawImage(3)
  next()
  canvas.drawImage(60)
  next()
  const gaps = [
    { at: 0, ms: 55, inside: { getImageData: 55 } },
    { at: 55, ms: 56, inside: { getImageData: 51, drawImage: 5 } },
    { at: 114, ms: 60, inside: { drawImage: 60 } },
  ]
  expect(screen.boardTrace!.read(0)).toEqual(gaps)
  expect(screen.boardTrace!.read(114)).toEqual([{ ...gaps[2], at: 0 }])
})

test('incomplete or reversed clocks never count as a fast sample', () => {
  for (const row of [
    { ready_ms: 20 },
    { sync_ms: 30, message_ms: 10, ready_ms: 60 },
    { sync_ms: 10, message_ms: 80, ready_ms: 60 },
  ]) {
    expect(() => latency_rows('paired ' + JSON.stringify(row), 'webkit', 1)).toThrow()
  }
})

test('the gate copies every test dependency needed to start its baseline board', () => {
  const workflow = readFileSync('.github/workflows/gate.yml', 'utf8')
  const copied = workflow
    .match(/cp --parents ([^]*?)\.\.\/main\b/)![1]!
    .match(/tests\/[\w./]+\.ts/g)!
  expect(copied).toContain('tests/fixtures/latency_board.ts')
  const scanner = new Bun.Transpiler({ loader: 'ts' })
  for (const file of copied) {
    for (const { path, kind } of scanner.scanImports(readFileSync(file, 'utf8'))) {
      if (!path.startsWith('.') || kind === 'dynamic-import') continue
      const local = join(dirname(file), path + '.ts')
      if (local.startsWith('tests/')) expect(copied).toContain(local)
    }
  }
})

test('the first list and the first drawing of the same board have distinct labels', () => {
  const sample = [
    'paired {"step":"first","board":"atlas","sync_ms":8,"message_ms":50,"ready_ms":120}',
    'paired {"picker":"first","board":"atlas","first_ms":20,"all_ms":80}',
  ]
  const rows = latency_rows(sample.join('\n'), 'webkit', 1)
  expect(new Set(rows.map((one) => one.scenario)).size).toBe(2)
})

test('picture bursts distinguish cached, simultaneous and back-to-back loads', () => {
  const request = (id: string, startTime: number, responseEnd: number, initiatorType = 'img') =>
    ({ name: '/api/picture?hash=' + id, startTime, responseEnd, initiatorType })
  const entries = [
    request('first', 10, 12),
    request('first', 12, 14, 'fetch'),
    request('second', 11, 12),
    request('second', 15, 15, 'fetch'),
    request('before', 3, 5),
    request('open', 14, 0),
    { ...request('other', 11, 13), name: '/api/page-shots?session=phase' },
  ]
  expect(picture_traffic({ entries, from: 6 })).toEqual({
    picture_reads: 4, picture_fetches: 2, picture_urls: 2, picture_peak: 2,
  })
})

test('the same board visited twice retains both desktop times on each visit', () => {
  const values = { board: 'small', sync_ms: 10, message_ms: 80, ready_ms: 140 }
  const lines = [1, 4].map((n) => 'paired ' + JSON.stringify({
    ...values, step: 'setup-' + n, stage_ms: n + 100, draw_ms: n + 150,
  }))
  const rows = latency_rows(lines.join('\n'), 'webkit', 1)
  expect(rows.map((row) => row.scenario)).toEqual(['paired setup-1 small', 'paired setup-4 small'])
  expect(rows[1]!.values).toMatchObject({ stage_ms: 104, draw_ms: 154, to_paint_ms: 60 })
})

test('the setup reporter separates drawing and presentation after the same tap', () => {
  const setup = {
    stage_sync_ms: 45, stage_message_ms: 200, stage_ms: 850,
    draw_sync_ms: 40, draw_message_ms: 90, draw_ms: 220,
  }
  const read = (sample: typeof setup) =>
    latency_rows('paired ' + JSON.stringify(sample), 'webkit', 1)[0]!.values
  expect(read(setup)).toMatchObject({
    stage_to_message_ms: 155, stage_to_paint_ms: 650,
    draw_to_message_ms: 50, draw_to_paint_ms: 130,
  })
  expect(() => read({ ...setup, draw_message_ms: 250 })).toThrow()
})

test('preview profiling adds small calls and releases inherited and own methods', async () => {
  const inherited = { getText: () => 'a label' }
  const shapes = [Object.create(inherited), Object.create(inherited), Object.create(inherited)]
  let next = 0
  const svg = Promise.resolve('<svg/>')
  const original = () => svg
  const editor = {
    getShapeUtil: () => shapes[next++],
    getShapeMaskedPageBounds: () => null,
    getSvgString: original,
    toImage: () => Promise.reject(new Error('interrupted')),
  }
  const stop = preview_costs(editor as unknown as Editor)
  for (const util of shapes) {
    for (let i = 0; i < 10; i++) expect(util.getText()).toBe('a label')
  }
  expect(editor.getSvgString()).toBe(svg)
  await expect(editor.toImage()).rejects.toThrow('interrupted')
  const result = stop()
  expect(editor.getSvgString).toBe(original)
  for (const util of shapes) expect(Object.hasOwn(util, 'getText')).toBe(false)
  expect(result).toMatchObject({ text_calls: 30, image_calls: 1, svg_calls: 1 })
  expect(result.image_total_ms).toBeGreaterThanOrEqual(0)
  expect(result.svg_total_ms).toBeGreaterThanOrEqual(0)
})

test('the first visit and return to the same followed board have different labels', () => {
  const output = ['atlas', 'ledger', 'atlas'].map((followed, i) =>
    'stage ' + JSON.stringify({ followed, stage_ms: 100 + i }),
  )
  const rows = latency_rows(output.join('\n'), 'webkit', 1)
  expect(rows.map((one) => one.scenario)).toEqual([
    'stage follow atlas', 'stage follow ledger', 'stage follow atlas return',
  ])
})

test('p95 needs twenty independent samples and retains the worst visit', () => {
  const times = Array.from({ length: 19 }, (_, i) => 19 - i)
  expect(distribution(times)).toEqual({ n: 19, p50: 10, p95: null, max: 19 })
  expect(distribution([...times, 990])).toEqual({ n: 20, p50: 10, p95: 19, max: 990 })
  expect(() => distribution([NaN])).toThrow()
})

test('old reports separate repeats, engines and revisits and refuse incomplete runs', () => {
  const scenario = 'stage follow atlas'
  const sample = (engine: string, repeat: number, stage_ms: number) =>
    ({ engine, scenario, repeat, values: { followed: 'atlas', stage_ms } })
  const samples = [
    sample('webkit', 1, 200), sample('webkit', 1, 80),
    sample('webkit', 2, 220), sample('chromium', 1, 100),
  ]
  const run = { profile: false, failures: [], samples }
  const all = latency_groups([run, run])
  expect(all.get('webkit,stage follow atlas,stage_ms')).toEqual([200, 220, 200, 220])
  expect(all.get('webkit,stage follow atlas return,stage_ms')).toEqual([80, 80])
  expect(all.get('chromium,stage follow atlas,stage_ms')).toEqual([100, 100])
  for (const change of [{ profile: true }, { failures: [{}] }, { samples: [] }]) {
    expect(() => latency_groups([run, { ...run, ...change }])).toThrow()
  }
})

test('interrupted runs and different application bundles cannot share a percentile', () => {
  const values = { stage_ms: 20 }
  const sample = { scenario: 'stage follow atlas', engine: 'webkit', repeat: 1, values }
  const run = { profile: false, failures: [], samples: [sample], bundle: 'a', status: 'passed' }
  for (const status of ['interrupted', 'timedout', 'failed']) {
    const partial = { ...run, status }
    expect(() => latency_groups([partial])).toThrow()
  }
  const other = { ...run, bundle: 'b' }
  expect(() => latency_groups([run, other])).toThrow()
  expect(latency_groups([run, run]).get('webkit,stage follow atlas,stage_ms')).toEqual([20, 20])
})

test('never pool two transports, count CPU once per batch, and keep wire units', () => {
  const values = ['werift', 'rust', 'rust-host', 'rust-parts'].flatMap((adapter) => [
    { adapter, ink_ms: 5, ack_ms: 8, goodput_mbps: 80, transfer_ms: 20 },
    { adapter, ink_ms: 11, ack_ms: 7, goodput_mbps: 81, transfer_ms: 21 },
    { adapter, cpu_ms: 14 },
  ])
  const output = values.map((value) => 'paired ' + JSON.stringify(value)).join('\n')
  const samples = latency_rows(output, 'webkit', 1)
  const groups = latency_groups([{ profile: false, failures: [], samples }])
  for (const adapter of ['werift', 'rust', 'rust-host', 'rust-parts']) {
    const key = 'webkit,paired ' + adapter
    expect(groups.get(key + ',cpu_ms')).toEqual([14])
    expect(groups.get(key + ',ink_ms')).toEqual([5, 11])
    expect(groups.get(key + ',ack_ms')).toEqual([8, 7])
    expect(groups.get(key + ',goodput_mbps')).toEqual([80, 81])
  }
})

test('a Rust rebuild cannot silently pool two different peers behind one browser bundle', () => {
  const values = { adapter: 'rust', ack_ms: 20 }
  const sample = { scenario: 'paired rust', engine: 'webkit', repeat: 1, values }
  const old = { profile: false, failures: [], samples: [sample], bundle: 'same' }
  const run = { ...old, rust: 'first' }
  expect(() => latency_groups([run, { ...run, rust: 'second' }])).toThrow('Rust')
  expect(() => latency_groups([old, run])).toThrow('Rust')
  expect(latency_groups([run, run]).get('webkit,paired rust,ack_ms')).toEqual([20, 20])
})

test('ink starts at dispatch on the page clock and waits for a new nonempty path', () => {
  for (const timeStamp of [90, 817207131541]) {
    const trial = { edits: [], ink: { id: 'old', ms: 1 } }
    let down = (_event: { timeStamp: number }) => {}
    let next = () => {}
    let now = 100
    let visible = false
    const shapes = [{ dataset: { shapeId: 'old' }, querySelector: () => true }]
    const globals = {
      window: {
        transportTrial: trial,
        addEventListener: (_: string, start: typeof down) => { down = start },
      },
      document: { querySelectorAll: () => shapes },
      performance: { now: () => now },
      requestAnimationFrame: (frame: () => void) => { next = frame },
    }
    runInNewContext('(' + arm_ink.toString() + ')()', globals)
    down({ timeStamp })
    shapes.push({ dataset: { shapeId: 'new' }, querySelector: () => visible })
    next()
    expect(trial.ink).toBeUndefined()
    visible = true
    now += 16
    next()
    expect(trial.ink).toEqual({ id: 'new', ms: 16 })
  }
})

test('each stroke starts a fresh transfer at input even after a scheduling gap', async () => {
  let now = 0
  let down = () => {}
  let fetches = 0
  const trial = { pending: undefined as Promise<unknown> | undefined }
  const page = {
    window: {
      transportTrial: trial,
      addEventListener: (name: string, start: typeof down, options: object) => {
        expect(name).toBe('pointerdown')
        expect(options).toEqual({ capture: true, once: true })
        down = start
      },
    },
    fetch: async () => {
      fetches++
      now += 10
      return { arrayBuffer: () => new Uint8Array(1) }
    },
    performance: { now: () => now },
    crypto: { subtle: { digest: () => new Uint8Array([5]) } },
  }
  for (let i = 1; i <= 3; i++) {
    runInNewContext('(' + arm_transfer.toString() + ')({ hash: "05", bytes: 1 })', page)
    now = i * 100
    expect(trial.pending).toBeUndefined()
    expect(fetches).toBe(i - 1)
    down()
    expect(fetches).toBe(i)
    expect(await trial.pending).toEqual({ begin: i * 100, finish: i * 100 + 10 })
  }
})
