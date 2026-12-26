// The page that draws, packed as Yink itself is (`yink/pack.ts`): one text, made into a function
// that is given the page's surroundings.

import { build, type Plugin } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { root, type Instrument, type Overlay } from '../yink/pack'

const here = path.join(root, 'src/simulation/pen')
const editor = path.join(root, 'node_modules/@tldraw/editor/dist-esm/lib')

// The names a page finds besides those of any program.
export const page_names = [
  'window', 'self', 'document', 'navigator', 'location', 'localStorage', 'sessionStorage',
  'requestAnimationFrame', 'cancelAnimationFrame', 'addEventListener', 'removeEventListener',
  'reportError', 'RTCPeerConnection',
] as const

// Parts of the page that only show things, and what stands in for each.
const left_out: [RegExp, string][] = [
  [/^@tldraw\/assets\/imports\.vite$/, 'export const getAssetUrlsByImport = () => ({})'],
  [/^\.\/stage_render$/, `
    export const render_heard = (session, data) => window.board_render_heard(session, data)`],
  [/^\.\/canvas_video$/, 'export const video_src_own = () => null'],
  [/\/useSyncDemo\.mjs$/, 'export const useSyncDemo = null'],
  [/\/Editor\.mjs$/, 'export class Editor {}'],
  [/\/GroupShapeUtil\.mjs$/, 'export class GroupShapeUtil {}'],
]

function page_plugin(overlay: Overlay, instrument: Instrument | null): Plugin {
  return {
    name: 'pen-page',
    setup(packing) {
      packing.onResolve({ filter: /^react$/ }, () => ({ path: path.join(here, 'shim_react.ts') }))
      packing.onResolve({ filter: /^tldraw$/ }, () => ({ path: path.join(here, 'shim_tldraw.ts') }))
      packing.onResolve({ filter: /^tldraw-editor\// }, ({ path: asked }) => (
        { path: path.join(editor, asked.slice('tldraw-editor/'.length)) }))
      for (const [filter, contents] of left_out) {
        const namespace = `left-out-${filter.source}`
        packing.onResolve({ filter }, ({ path: asked, importer }) =>
          // The server's side has files of the same names.
          importer.includes('/src/shared/') ? null : { path: asked, namespace })
        packing.onLoad({ filter: /./, namespace }, () => ({ contents, loader: 'js' }))
      }
      packing.onLoad({ filter: /\/src\/(client|shared)\/.*\.tsx?$/ }, ({ path: file }) => {
        const at = path.relative(root, file)
        const source = overlay.get(at) ?? fs.readFileSync(file, 'utf8')
        const contents = instrument === null ? source : instrument(at, source)
        return { contents, loader: file.endsWith('x') ? 'tsx' : 'ts' }
      })
    },
  }
}

export async function pen_text(
  overlay: Overlay = new Map(), instrument: Instrument | null = null,
): Promise<string> {
  const packed = await build({
    entryPoints: [path.join(here, 'page.ts')],
    absWorkingDir: root,
    bundle: true,
    platform: 'browser',
    format: 'cjs',
    target: 'esnext',
    write: false,
    logLevel: 'silent',
    define: {
      'process.env.NODE_ENV': '"production"', 'import.meta.url': '__yink_url',
      'Math.random': '__math_random',
    },
    plugins: [page_plugin(overlay, instrument)],
  })
  return packed.outputFiles[0]!.text
}
