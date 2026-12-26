// Yink's page, packed from its real source into one text, with the same changes to its libraries
// that the real build makes: they are taken from `vite.config.ts`, so there is one list of them.

import { build, transform, type Plugin } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../../shared/assert'
import { Pack, root, type Instrument, type Overlay } from '../yink/pack'
import { dom_module, dom_text, type DomModule } from './dom'
import { names_live, page_names } from './names'
import { styles_read, type Styles } from './styles'

type Transform = (this: { error(words: string): never }, code: string, id: string) =>
  { code: string } | null
type BuildPlugin = {
  readonly name: string
  readonly transform?: unknown
  readonly buildEnd?: unknown
}
type BuildChanges = { changes: BuildPlugin[]; define: Record<string, string> }

// The build's own changes to pinned libraries: each names one file, and fails when it reads
// otherwise than expected or was not seen.
async function build_changes(): Promise<BuildChanges> {
  // It reads files of Yink by their names from the root.
  const from = process.cwd()
  process.chdir(root)
  const { default: config } = await import('../../../vite.config').finally(() =>
    process.chdir(from))
  const { plugins, define } = config as {
    plugins: (BuildPlugin | BuildPlugin[])[]; define: Record<string, string>
  }
  const changes = plugins.flat().filter((one) =>
    typeof one.transform === 'function' && typeof one.buildEnd === 'function' &&
    !one.name.startsWith('vite:'))
  assert(changes.length >= 10, 'the build changes its libraries')
  return { changes, define }
}

function failed(words: string): never {
  throw new Error(words)
}

// The name of the part of the page that React was at, for whoever reads of its error.
const part_named = '(function(f){while(f&&typeof f.type!=="function")f=f.return;' +
  'return" in "+(f?f.type.name:"?")})(b)'

// Each time React runs a part of the page, the page is told: one that never rests is stopped. When
// React itself gives up on one, it says which.
function renders_counted(code: string): string {
  const start = 'function Nh(a,b,c,d,e,f){'
  const endless = 'zk=null,Error(p(185))'
  for (const one of [start, endless]) {
    assert(code.split(one).length === 2, 'React does this in the one place')
  }
  return code.replace(start, `${start}__yink_turn();`)
    .replace(endless, `zk=null,Error(p(185)+${part_named})`)
}

function page_plugin(
  changes: readonly BuildPlugin[],
  overlay: Overlay,
  instrument: Instrument | null,
): Plugin {
  return {
    name: 'yink-page',
    setup(packing) {
      // The build's changes name files of Yink from its root.
      packing.onResolve({ filter: /^\/src\// }, ({ path: at }) => ({ path: root + at }))
      // The build gives a file of a library its own address, and the page fetches it there.
      packing.onLoad({ filter: /\/node_modules\/.*\.(svg|png|woff2?|ttf|json)$/ },
        ({ path: file }) => file.endsWith('.json') && !file.includes('/@tldraw/assets/') ? null
          : { contents: `/assets/${path.basename(file)}`, loader: 'text' })
      packing.onLoad({ filter: /\.(m?js|tsx?)$/ }, ({ path: file }) => {
        const own = file.startsWith(`${root}/src/`)
        const at = path.relative(root, file)
        if (own) {
          let source = overlay.get(at) ?? fs.readFileSync(file, 'utf8')
          if (instrument !== null) source = instrument(at, source)
          return { contents: source, loader: file.endsWith('x') ? 'tsx' : 'ts' }
        }
        let code: string | null = null
        for (const { transform } of changes) {
          code ??= fs.readFileSync(file, 'utf8')
          code = (transform as Transform).call({ error: failed }, code, file)?.code ?? code
        }
        // A frame's own copy of React is as it comes.
        const counts = code !== null && file.endsWith('/react-dom.production.min.js')
        if (counts) code = renders_counted(code!)
        return code === null ? null : { contents: code, loader: 'js' }
      })
      packing.onEnd(({ errors }) => {
        if (errors.length > 0) return
        for (const { buildEnd } of changes) (buildEnd as () => void).call({ error: failed })
      })
    },
  }
}

// A part the page fetches later is asked for over the network, as the real build has it.
const later = /Promise\.resolve\(\)\.then\(\(\) => \((init_(\w+)\(\))/g

export type PageTexts = {
  readonly page: string
  // The browser it is drawn in.
  readonly dom: string
  readonly styles: string
  // The scripts the page fetches later, by the name each has here.
  readonly parts: readonly string[]
  // What runs beside the page from a file of its own, by the name of the file.
  readonly workers: Readonly<Record<string, string>>
}

export type PagePack = {
  readonly pack: Pack
  readonly dom: DomModule
  // What the page's text is given by name.
  readonly names: readonly string[]
  readonly parts: readonly string[]
  readonly styles: Styles
  readonly workers: ReadonlyMap<string, string>
}

export const page_pack = ({ page, dom, styles, parts, workers }: PageTexts): PagePack => ({
  pack: new Pack('page', page, page_names), dom: dom_module(dom), names: page_names, parts,
  styles: styles_read(styles), workers: new Map(Object.entries(workers)),
})

// The scripts beside the page that the build gives a file of their own: those the page starts by
// the name of their source.
async function workers_make(
  sources: ReadonlySet<string>, define: Record<string, string>, plugin: Plugin,
): Promise<Record<string, string>> {
  const workers: Record<string, string> = {}
  for (const source of sources) {
    const packed = await build({
      entryPoints: [path.join(root, 'src/client', source)], absWorkingDir: root, bundle: true,
      platform: 'browser', format: 'iife', target: 'esnext', write: false, logLevel: 'silent',
      define: { ...define, 'process.env.NODE_ENV': '"production"' }, plugins: [plugin],
    })
    workers[path.basename(source, '.ts')] = packed.outputFiles[0]!.text
  }
  return workers
}

// The program of a live component's frame, which the build puts into the compiler as a text. It is
// packed here once more, as the build does, for what is changed in its source to be in it.
async function frame_program(plugin: Plugin): Promise<string> {
  const packed = await build({
    entryPoints: [path.join(root, 'src/client/live_runtime.ts')], absWorkingDir: root,
    bundle: true, format: 'iife', globalName: 'YinkLive', minify: true, write: false,
    logLevel: 'silent', define: { 'process.env.NODE_ENV': '"production"' }, plugins: [plugin],
  })
  return JSON.stringify(packed.outputFiles[0]!.text)
}
const starts_worker = /new Worker\(new URL\((['"])\.\/([\w.]+)\1/g

export async function page_texts(
  overlay: Overlay = new Map(),
  instrument: Instrument | null = null,
): Promise<PageTexts> {
  const { changes, define } = await build_changes()
  const plain = page_plugin([], overlay, instrument)
  define.__LIVE_RUNTIME__ = await frame_program(plain)
  const packed = await build({
    entryPoints: [path.join(root, 'src/client/main.ts')],
    absWorkingDir: root,
    bundle: true,
    platform: 'browser',
    format: 'cjs',
    target: 'esnext',
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
    // Nothing is written: this only names what comes out.
    outdir: '/page',
    define: {
      ...Object.fromEntries(names_live.map((name) => [name, `window.${name}`])),
      ...define, 'import.meta.url': '__yink_url', 'import.meta.env': '__yink_env',
      'process.env.NODE_ENV': '"production"', 'Math.random': '__math_random',
    },
    plugins: [page_plugin(changes, overlay, instrument)],
  })
  const parts: string[] = []
  const file = (end: string) => packed.outputFiles.find((one) => one.path.endsWith(end))!.text
  // Written flat, as older browsers need it: one rule stands in no other.
  const flat = await transform(file('.css'), { loader: 'css', target: 'safari15' })
  const text = file('.js').replace(later, (_whole, call: string, name: string) => {
    parts.push(name)
    return `__yink_part(${JSON.stringify(name)}).then(() => (__yink_part_run(() => ${call})`
  })
  const sources = new Set([...text.matchAll(starts_worker)].map(([, , at]) => at!))
  return {
    page: text, dom: await dom_text(), styles: flat.code, parts: [...new Set(parts)],
    workers: await workers_make(sources, define, plain),
  }
}
