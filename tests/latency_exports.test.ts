// Execute the same pinned SDK passages as the browser with each async boundary held.
// A dismissed export must unwind without laying out, embedding or serialising more content.
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import config from '../vite.config'
import { canvas_reads } from '../src/client/picture_reads'
import { microtasks_drain, VirtualTime } from '../src/simulation/virtual_time'

function transformed(file: string, name: string, library = '@tldraw/editor') {
  type Patch = {
    name: string
    transform(code: string, id: string): { code: string }
  }
  const plugins = config.plugins as Patch[]
  const path = 'node_modules/' + library + '/dist-esm/lib/' + file + '.mjs'
  const source = readFileSync(path, 'utf8')
  return plugins.find((plugin) => plugin.name === name)!.transform(source, path).code
}

const module_text = transformed('exports/exportToSvg', 'styles-read-in-turns')
const start = module_text.indexOf('async function applyChangesToForeignObjects(')
const end = module_text.indexOf('export {', start)
const embed = module_text.slice(start, end)

for (const preview of [false, true]) {
  const name = preview ? 'preview' : 'regular SVG'
  for (const stage of ['media', 'resources', 'fonts', 'embed', 'complete']) {
    test(name + ' work respects dismissal during ' + stage, async () => {
      const gone = new AbortController()
      const seen: string[] = []
      const wait = async (name: string) => {
        seen.push(name)
        await Promise.resolve()
        if (stage === name) gone.abort()
      }
      class StyleEmbedder {
        fonts = { startFindingDocumentFontFaces: () => {} }
        readRootElementStyles() { seen.push('styles') }
        fetchResources() { return wait('resources') }
        getFontFaceCss() { return wait('fonts') }
        unwrapCustomElements() { seen.push('unwrap') }
        embedStyles() { return wait('embed') }
        dispose() { seen.push('dispose') }
      }
      class PreviewLabels {
        repeated() { return false }
        apply() { seen.push('copies') }
      }
      const svg = { querySelectorAll: () => [{}] }
      const globals = {
        PreviewLabels, detach: preview ? () => seen.push('detach') : undefined,
        StyleEmbedder, embedMedia: () => wait('media'), svg, signal: gone.signal,
        setTimeout: (callback: () => void) => callback(), performance, background_turn: () => {},
      }
      const invoke = 'applyChangesToForeignObjects(svg, signal, detach)'
      const result = runInNewContext(embed + invoke, globals)
      const steps = ['media', 'styles', 'resources', 'fonts', 'unwrap', 'embed']
      if (preview) {
        steps.splice(-1, 0, 'detach')
        steps.push('copies')
      }
      if (stage === 'complete') {
        await result
        expect(seen).toEqual([...steps, 'dispose'])
      } else {
        await expect(result).rejects.toMatchObject({ name: 'AbortError' })
        expect(seen).toEqual([...steps.slice(0, steps.indexOf(stage) + 1), 'dispose'])
      }
    })
  }
}

const methods = transformed('editor/Editor', 'image-signal')
for (const stage of ['entry', 'fonts', 'element']) {
  test('cancellation after ' + stage + ' stops SVG output before the next step', async () => {
    const gone = new AbortController()
    const calls: string[] = []
    const wait = async (name: string) => {
      calls.push(name)
      await Promise.resolve()
      if (name === stage) gone.abort()
    }
    const start = methods.indexOf('  async getSvgElement(')
    const end = methods.indexOf('  async toImage(', start)
    const source = 'class Editor {' + methods.slice(start, end) + '}'
    const globals = {
      toShapeIds: () => ['shape:a'],
      exportToSvg: async () => { await wait('element'); return { svg: {} } },
      XMLSerializer: class { serializeToString() { calls.push('serialize') } },
    }
    const editor = runInNewContext(source + '\nnew Editor()', globals)
    editor.options = {}
    editor.fonts = { loadRequiredFontsForCurrentPage: () => wait('fonts') }
    if (stage === 'entry') gone.abort()
    const result = editor.getSvgString(['shape:a'], { signal: gone.signal })
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    const expected = { entry: [], fonts: ['fonts'], element: ['fonts', 'element'] }
    expect(calls).toEqual(expected[stage as keyof typeof expected])
  })
}

function style_embedder(globals: object) {
  const code = transformed('exports/StyleEmbedder', 'styles-read-plain')
  const body = code.slice(code.indexOf('class StyleEmbedder'), code.indexOf('function styleFrom'))
  return runInNewContext(body + '\nnew StyleEmbedder()', globals)
}

// Drive the SDK's actual style loops with a clock that advances by the cost
// of one label. A small export still finishes without waiting for a turn.
function style_writer(ms: number, cancel: boolean) {
  const gone = new AbortController()
  const events: string[] = []
  let now = 0
  const globals = {
    FontEmbedder: class {},
    elementStyle: (key: string) => ({
      setProperty: () => {
        events.push(key)
        now += ms
      },
    }),
    performance: { now: () => now },
    background_turn: async () => {
      events.push('turn')
      if (cancel) gone.abort()
    },
  }
  const writer = style_embedder(globals)
  for (const id of ['one', 'two', 'three']) writer.styles.set(id, { self: { color: 'black' } })
  const write = async () => writer.embedStyles(gone.signal)
  return { write, events }
}

test('style writes yield between expensive elements and before serialization', async () => {
  for (const cost of [1, 10]) {
    const { write, events } = style_writer(cost, false)
    expect(await write()).toBe('')
    const seen = ['one', 'two', 'three']
    expect(events).toEqual(cost > 8 ? seen.flatMap((id) => [id, 'turn']) : seen)
  }
})

test('dismissal at a style write prevents the rest of the export', async () => {
  const { write, events } = style_writer(12, true)
  await expect(write()).rejects.toMatchObject({ name: 'AbortError' })
  expect(events).toEqual(['one', 'turn'])
})

test('only possible CSS URLs need parsing, even beside text and mixed case', async () => {
  const parsed: string[] = []
  const fonts: string[] = []
  const globals = {
    FontEmbedder: class { onFontFamilyValue(font: string) { fonts.push(font) } },
    objectMapValues: Object.values,
    parseCssValueUrls: (value: string) => {
      parsed.push(value)
      return []
    },
  }
  const writer = style_embedder(globals)
  const first = 'url("texture.png")'
  const second = 'left top URL ( paper.png )'
  writer.styles.set('card', {
    self: { 'font-family': 'serif', color: 'red', background: first },
    before: { color: 'rgb(0,0,0)', background: second },
  })
  await writer.fetchResources()
  expect(parsed).toEqual([first, second])
  expect(fonts).toEqual(['serif'])
})

// Use the actual pinned SDK clock race and our transformed SVG completion
// path. A deadline can expire while the root is mounted but still empty.
function export_with_deadline(time: VirtualTime, mounted: Promise<void>) {
  const path = 'node_modules/@tldraw/editor/dist-esm/lib/exports/ExportDelay.mjs'
  const code = readFileSync(path, 'utf8')
  const body = code.slice(code.indexOf('class ExportDelay'), code.indexOf('__decorateClass(['))
  const sleep = (ms: number) => new Promise<void>((done) => { time.timeout_set(done, ms) })
  const promiseWithResolve = () => {
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    return Object.assign(promise, { resolve, reject })
  }
  const svg = transformed('exports/getSvgJsx', 'mounted-shapes')
  const init = svg.slice(svg.indexOf('const exportDelay = new ExportDelay('),
    svg.indexOf('function getExportDefaultBounds'))
  const result = runInNewContext(body + '\nfunction start() {\n' + init + '\nstart()', {
    promiseWithResolve, sleep, noop: () => {}, console: { warn: () => {} },
    editor: { options: { maxExportDelayMs: 5000 } }, opts: {}, SvgExport: {},
    jsx: (_component: object, props: object) => props,
    preserveAspectRatio: '', scale: 1, bbox: {}, background: false, singleFrameShapeId: null,
    isDarkMode: false, colorMode: 'light', renderingShapes: [], w: 1, h: 1, trimPadding: 0,
  })
  expect(result.mounted()).toBe(false)
  void mounted.then(result.jsx.onMount)
  const start = module_text.indexOf('await result.exportDelay.resolve();')
  const end = module_text.indexOf('const svg = renderTarget.firstElementChild;', start)
  const finish = module_text.slice(start, end)
  return runInNewContext('(async () => {' + finish + '})()', { result, opts: {} })
}

for (const duration of [100, 3000]) {
  test('an export cannot publish before all three ' + duration + 'ms images mount', async () => {
    const time = new VirtualTime()
    const reads = canvas_reads('https:', true, undefined, (url) => new Promise((done) => {
      time.timeout_set(() => done(url), duration)
    }), time)
    const images = ['one', 'two', 'three'].map((name) => reads.read(name))
    const mounted = Promise.all(images).then(() => {})
    const outcome: string[] = []
    const job = export_with_deadline(time, mounted)
    job.then(() => outcome.push('publish'), () => outcome.push('incomplete'))
    const until = time.now_ms() + 5000
    for (let n = 0; n < 12 && time.run_next(until); n++) await microtasks_drain()
    await microtasks_drain()
    expect(outcome).toEqual([duration === 100 ? 'publish' : 'incomplete'])
    if (duration === 3000) {
      expect(time.run_next(time.now_ms() + 1000)).toBe(true)
      await microtasks_drain()
      expect(outcome).toEqual(['incomplete'])
    }
    reads.stop()
  })
}

// A first lookup can finish after the editor has already abandoned its SVG.
// Use one asset object for every visit, as the SDK's cache keys by identity.
function image_export(first: () => Promise<string | null>, bad?: string, owned = true) {
  const code = transformed('shapes/image/ImageShapeUtil', 'export-picture', 'tldraw')
  const helper = code.slice(code.indexOf('async function getDataURIFromURL'),
    code.indexOf('const messages ='))
  const method = code.slice(code.indexOf('  async toSvg('), code.indexOf('  onDoubleClickEdge('))
  const src = '/api/picture?session=one&hash=' + 'a'.repeat(64)
  const asset = { id: 'asset:' + 'a'.repeat(64), props: { src: owned ? src : null } }
  let reads = 0
  class WeakCache {
    items = new WeakMap()
    get(key: object, load: () => Promise<unknown>) {
      if (!this.items.has(key)) this.items.set(key, load())
      return this.items.get(key)
    }
  }
  const globals = {
    WeakCache, getUncroppedSize: () => ({ w: 200 }),
    getIsAnimated: () => false, SvgImage: {}, jsx: (_: object, props: object) => props,
    FileHelpers: { blobToDataUrl: () => 'embedded' },
    console: { error: () => {} },
    fetch: async () => {
      const problem = reads === 1 ? bad : null
      if (problem === 'reject') throw new Error('offline')
      return new Response(problem === 'empty' ? '' : 'image', {
        headers: { 'content-type': problem === 'type' ? 'text/html' : 'image/png' },
        status: problem === 'status' ? 403 : 200,
      })
    },
  }
  const image = runInNewContext(helper + '\n({' + method + '})', globals)
  image.editor = { getAsset: () => asset }
  const load = () => ++reads === 1 ? first() : Promise.resolve(src)
  const run = () => image.toSvg({ props: { assetId: asset.id } }, { resolveAssetUrl: load })
  return { run, reads: () => reads }
}

for (const reason of ['timeout', 'reject', 'status', 'type', 'empty']) {
  test('a required picture can reload after ' + reason, async () => {
    const clock = new VirtualTime()
    const first = Promise.withResolvers<string | null>()
    clock.timeout_set(() => first.resolve(reason === 'timeout' ? null : '/api/picture?x'), 20_000)
    const { run, reads } = image_export(() => first.promise, reason)
    const failed = run()
    expect(clock.run_next(clock.now_ms() + 5000)).toBe(false)
    expect(clock.run_next(clock.now_ms() + 15000)).toBe(true)
    await expect(failed).rejects.toThrow()
    expect((await run()).src).toBe('embedded')
    expect((await run()).src).toBe('embedded')
    expect(reads()).toBe(2)
  })
}

test('the exporter still omits a picture with no supported source', async () => {
  const { run } = image_export(async () => null, undefined, false)
  expect(await run()).toBeNull()
})
