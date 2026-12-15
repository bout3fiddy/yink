// Execute the same pinned SDK passages as the browser with each async boundary held.
// A dismissed export must unwind without laying out, embedding or serialising more content.
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import config from '../vite.config'

function transformed(file: string, name: string) {
  type Patch = {
    name: string
    transform(code: string, id: string): { code: string }
  }
  const plugins = config.plugins as Patch[]
  const path = 'node_modules/@tldraw/editor/dist-esm/lib/' + file + '.mjs'
  const source = readFileSync(path, 'utf8')
  return plugins.find((plugin) => plugin.name === name)!.transform(source, path).code
}

const module_text = transformed('exports/exportToSvg', 'styles-read-in-turns')
const start = module_text.indexOf('async function applyChangesToForeignObjects(')
const end = module_text.indexOf('export {', start)
const embed = module_text.slice(start, end)

for (const stage of ['media', 'resources', 'fonts', 'embed', 'complete']) {
  test('SVG work respects dismissal during ' + stage, async () => {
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
    const svg = { querySelectorAll: () => [{}] }
    const globals = {
      StyleEmbedder, embedMedia: () => wait('media'), svg, signal: gone.signal,
      setTimeout: (callback: () => void) => callback(), performance, background_turn: () => {},
    }
    const result = runInNewContext(embed + 'applyChangesToForeignObjects(svg, signal)', globals)
    const steps = ['media', 'styles', 'resources', 'fonts', 'unwrap', 'embed']
    if (stage === 'complete') {
      await result
      expect(seen).toEqual([...steps, 'dispose'])
    } else {
      await expect(result).rejects.toMatchObject({ name: 'AbortError' })
      expect(seen).toEqual([...steps.slice(0, steps.indexOf(stage) + 1), 'dispose'])
    }
  })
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
