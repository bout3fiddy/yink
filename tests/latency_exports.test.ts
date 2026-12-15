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

for (const stage of ['media', 'resources', 'fonts', 'complete']) {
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
      embedStyles() { seen.push('embed') }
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
