// Yink's real source, packed into one text for each kind of program it runs as, and made into a
// function that is given the outside. Calling it starts a fresh copy: nothing one copy remembers
// is known to another, as with programs of their own. The source itself is not changed for this.

import { build, type Plugin } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import qrcode from 'qrcode-generator'
import { assert } from '../../shared/assert'
import { meetings_library } from '../outside/meetings_library'
import { require_make } from '../outside/modules'
import { live_library } from '../outside/node_http'
import type { Program } from '../outside/program'
import { entry_begins, probe_names, probes_make } from './instrument'
import { root, version } from './version'

export { root }

// Where a release's source is, and the number it goes by.
export type Source = { readonly root: string; readonly version: string }

export type PackName = 'command' | 'picture_thread' | 'handshake' | 'names' | 'roads'
// Other contents for some files, by path from the root: how a run tries Yink as it was, or broken.
export type Overlay = ReadonlyMap<string, string>
// Changes a source file as it is packed, such as to count the lines that run.
export type Instrument = (file: string, source: string) => string

const names = [
  'require', 'module', 'exports', '__yink_url', '__math_random', '__reached', '__broken',
  ...probe_names, 'process', 'console',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate',
  'queueMicrotask', 'Date', 'performance', 'crypto', 'fetch', 'WebSocket', 'AbortSignal', 'Bun',
  'BroadcastChannel', '__picture_code', '__meetings_library', '__live_library', 'globalThis',
  'global',
]
const entries: Record<PackName, string> = {
  command: 'src/cli/main.ts',
  picture_thread: 'src/server/picture_copy_thread.ts',
  // What Yink runs at Cloudflare: the handshake server, and the register of names.
  handshake: 'src/relay/worker.ts',
  names: 'src/names/worker.ts',
  // The part of a page that takes what it asks straight to its computer.
  roads: 'src/client/roads.ts',
}
// What of the entry runs at once, made into something to wait for.
const entry_starts = [
  "if (process.argv[2] === '--script-try-child')", 'const exit_code = await main(',
]

// The picture of an address for a camera takes long to work out, and few addresses are asked for
// over and over: each is worked out once for all copies, by the same library.
const picture_codes = new Map<string, boolean[][]>()
function picture_code(size: 0, level: 'L', text: string): boolean[][] {
  const key = `${size} ${level} ${text}`
  let rows = picture_codes.get(key)
  if (rows === undefined) {
    const code = qrcode(size, level)
    code.addData(text)
    code.make()
    const count = code.getModuleCount()
    rows = Array.from({ length: count }, (_, row) =>
      Array.from({ length: count }, (_, column) => code.isDark(row, column)))
    if (picture_codes.size > 500) picture_codes.clear()
    picture_codes.set(key, rows)
  }
  return rows
}
const picture_library = `export default (size, level) => {
  let text = '', rows = null
  return {
    addData: (more) => void (text += more),
    make: () => void (rows = __picture_code(size, level, text)),
    getModuleCount: () => rows.length,
    isDark: (row, column) => rows[row][column],
  }
}`

// The library that meets a device where Yink's own helper program does not run. Channels between
// computers are the run's, so what the library does is as well.
const library_stands = 'export const { RTCPeerConnection, parseMessage } = __meetings_library()'
// The library that keeps the live connections of a server that runs with Node.
const live_stands = 'export const { WebSocketServer, WebSocket } = __live_library()'

function source_plugin(overlay: Overlay, instrument: Instrument | null, from: Source): Plugin {
  const { root } = from
  return {
    name: 'yink-source',
    setup(packing) {
      packing.onLoad({ filter: /\/qrcode-generator\/.*\.m?js$/ }, () =>
        ({ contents: picture_library, loader: 'js' }))
      packing.onResolve({ filter: /^werift$/ }, () => ({ path: 'werift', namespace: 'meetings' }))
      packing.onLoad({ filter: /./, namespace: 'meetings' }, () =>
        ({ contents: library_stands, loader: 'js' }))
      packing.onResolve({ filter: /^ws$/ }, () => ({ path: 'ws', namespace: 'live' }))
      packing.onLoad({ filter: /./, namespace: 'live' }, () =>
        ({ contents: live_stands, loader: 'js' }))
      packing.onLoad({ filter: /\/package\.json$/ }, ({ path: file }) => {
        if (file !== `${root}/package.json`) return null
        const said = JSON.parse(fs.readFileSync(file, 'utf8')) as object
        return { contents: JSON.stringify({ ...said, version: from.version }), loader: 'json' }
      })
      packing.onLoad({ filter: /\/src\/.*\.tsx?$/ }, ({ path: file }) => {
        if (!file.startsWith(`${root}/src/`)) return null
        const at = path.relative(root, file)
        let source = overlay.get(at) ?? fs.readFileSync(file, 'utf8')
        if (at === entries.command) {
          source = source.replace(/^#!.*\n/, '\n')
          const start = Math.min(...entry_starts.map((words) => source.indexOf(words))
            .filter((found) => found > 0))
          assert(Number.isFinite(start), 'the entry starts where it did')
          source = source.slice(0, start) +
            `${entry_begins}${source.slice(start)}\n})()\n`
        }
        if (instrument !== null) source = instrument(at, source)
        return { contents: source, loader: file.endsWith('x') ? 'tsx' : 'ts' }
      })
    },
  }
}

export class Pack {
  private readonly make: (...given: unknown[]) => void
  // Where each source file begins in the text, to say where an error came from.
  private readonly files: { line: number; file: string }[] = []

  // The names its text finds, besides the language's own.
  private readonly given: readonly string[]

  constructor(readonly name: string, readonly text: string, extra: readonly string[] = []) {
    this.given = [...new Set([...names, ...extra])]
    const named = `${text}\n//# sourceURL=yink-${name}.js`
    this.make = new Function(...this.given, named) as Pack['make']
    text.split('\n').forEach((line, at) => {
      const file = /^\s*\/\/ ((?:src|node_modules)\/\S+)$/.exec(line)?.[1]
      if (file !== undefined) this.files.push({ line: at, file })
    })
  }

  // Starts a fresh copy, and gives what its entry exports.
  start(
    program: Program,
    url: string,
    given: Record<string, unknown> = {},
    port: unknown = null,
    thread: Parameters<typeof require_make>[1] = null,
  ): Record<string, unknown> {
    const module = { exports: {} as Record<string, unknown> }
    const globals = program.globals()
    const all: Record<string, unknown> = {
      ...globals, ...given, module, exports: module.exports, __yink_url: url,
      require: require_make(program, thread, port), ...probes(),
      __picture_code: picture_code, __live_library: live_library,
      __meetings_library: () => {
        const { meetings } = program.computer.network
        if (meetings === null) throw program.not_simulated('a meeting of two computers')
        return meetings_library(meetings, program)
      },
    }
    this.make(...this.given.map((name) => all[name]))
    return module.exports
  }

  // Where each line of the text begins, found when the first is asked for.
  private starts: number[] | null = null

  private line(number: number): string {
    if (this.starts === null) {
      this.starts = [0]
      for (let at = this.text.indexOf('\n'); at !== -1; at = this.text.indexOf('\n', at + 1)) {
        this.starts.push(at + 1)
      }
    }
    const [from, next] = [this.starts[number], this.starts[number + 1]]
    return from === undefined ? '' : this.text.slice(from, next)
  }

  // The source file and the function a line of the packed text belongs to.
  where(stack: string): string[] {
    const at: string[] = []
    const pattern = new RegExp(`(\\S+)?[ @]*\\(?(?:\\S*/)?yink-${this.name}\\.js:(\\d+)`, 'g')
    for (const [, name, line] of stack.matchAll(pattern)) {
      // The function made of the text begins two lines above it.
      const number = Number(line) - 3
      let found = this.files[0]
      for (const file of this.files) if (file.line <= number) found = file
      const words = this.line(number).trim().slice(0, 100)
      at.push(`${found?.file ?? '?'} ${name ?? ''}: ${words}`)
      if (at.length >= 40) break
    }
    return at
  }
}

// How often each counted statement ran, over all copies, the number of the break that is made now,
// if any, and which breaks would have mattered. See `instrument.ts`.
export let reached = new Uint32Array(0)
export const broken = new Int32Array([-1])
export let met = new Uint8Array(0)
let made = probes_make(broken, met)
export function reached_size(statements_count: number, breaks_count: number): void {
  reached = new Uint32Array(statements_count)
  met = new Uint8Array(breaks_count)
  made = probes_make(broken, met)
}
// What the changed source finds by name, wherever it runs.
export const probes = () => ({ __reached: reached, __broken: broken, ...made })

export async function pack_text(
  name: PackName,
  overlay: Overlay = new Map(),
  instrument: Instrument | null = null,
  from: Source = { root, version },
): Promise<string> {
  const packed = await build({
    entryPoints: [path.join(from.root, entries[name])],
    absWorkingDir: from.root,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'esnext',
    write: false,
    logLevel: 'silent',
    external: ['bun:*', 'node:*', 'bufferutil', 'utf-8-validate'],
    loader: { '.ttf': 'dataurl' },
    define: { 'import.meta.url': '__yink_url', 'Math.random': '__math_random' },
    plugins: [source_plugin(overlay, instrument, from)],
  })
  return packed.outputFiles[0]!.text
}
