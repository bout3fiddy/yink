import { build } from 'esbuild'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { Window as HappyWindow } from 'happy-dom'
import { assert } from '../../shared/assert'
import { root } from '../yink/pack'
import { elements_fill_in } from './elements'
import { selectors_fill_in } from './selectors'

type Passage = readonly [from: string, to: string]

const listeners_here = 'let listeners = this[PropertySymbol.listeners][eventPhase].get(type);'
const removing = `    removeEventListener(type, listener) {`

const handled = [
  'AbortSignal', 'FileReader', 'MediaQueryList', 'MediaStream', 'MediaStreamTrack',
  'PermissionStatus', 'RemotePlayback', 'Screen', 'ScreenDetails', 'TextTrack', 'TextTrackCue',
  'TextTrackList',
]

const passages: Record<string, readonly Passage[]> = {
  'window/BrowserWindow.js': [[
    '            VM.createContext(this);',
    '            for (const name of __built_in) this[name] = globalThis[name];\n' +
      '            return;',
  ]],
  'window/WindowBrowserContext.js': [
    ['.browserFrames] = new Map()', '.browserFrames] = new WeakMap()'],
    ['.get(this.#window[PropertySymbol.internalId])', '.get(this.#window)'],
    ['.set(window[PropertySymbol.internalId], browserFrame)', '.set(window, browserFrame)'],
    ['.delete(window[PropertySymbol.internalId])', '.delete(window)'],
  ],
  'mutation-observer/MutationObserverListener.js': [[
    'new WeakRef(this.#listenerCallback)', '__held(this.#listenerCallback)',
  ]],
  'nodes/node/Node.js': [[
    '    [PropertySymbol.clearCache]() {',
    '    [PropertySymbol.clearCache]() {\n        __changed(this[PropertySymbol.window]);',
  ]],
  'animation/Animation.js': [[
    'this.#rejectFinished?.(', 'this.finished.catch(() => {});\n        this.#rejectFinished?.(',
  ]],
  'animation/DocumentTimeline.js': [
    ['this.#originTime = options.originTime ?? 0;', `this.#originTime = options.originTime ?? 0;
        this.clock = options.clock;`],
    ['performance.now()', '(this.clock()?.performance.now() ?? 0)'],
  ],
  'nodes/document/Document.js': [[
    'new DocumentTimeline()', 'new DocumentTimeline({ clock: () => this[PropertySymbol.window] })',
  ]],
  'query-selector/QuerySelector.js': [
    ["import SelectorParser from './SelectorParser.js';",
      "import SelectorParser from './SelectorParser.js';\n" +
        "import SelectorItem from './SelectorItem.js';"],
    ['//# sourceMappingURL=QuerySelector.js.map',
      '__selectors(QuerySelector, SelectorParser, SelectorItem, NodeList, PropertySymbol);'],
  ],
  'query-selector/SelectorItem.js': [[
    "            case 'has':\n", `            case 'has':
                if (pseudo.arguments && pseudo.arguments[0] !== '+') {
                    const within = pseudo.arguments.split(/,(?![^(]*\\))/)
                        .map((one) => ':scope ' + one.trim()).join(',');
                    return element.querySelector(within) ? { priorityWeight: 10 } : null;
                }\n`,
  ]],
  'nodes/html-image-element/HTMLImageElement.js': [[
    "        if (attribute[PropertySymbol.name] === 'src') {\n",
    `        if (attribute[PropertySymbol.name] === 'src') {
            const page = this[PropertySymbol.window].__page;
            if (page) return page.picture_load(this, attribute[PropertySymbol.value]);\n`,
  ]],
  'nodes/html-iframe-element/HTMLIFrameElement.js': [
    ['    get contentWindow() {', `    get contentWindow() {
        const page = this[PropertySymbol.window].__page;
        if (page) return page.frame_window(this);`],
    ['    #loadPage() {', `    #loadPage() {
        const page = this[PropertySymbol.window].__page;
        if (page) return page.frame_load(this);`],
    ['    #unloadPage() {', `    #unloadPage() {
        const page = this[PropertySymbol.window].__page;
        if (page) return page.frame_load(this);`],
  ],
  'nodes/html-anchor-element/HTMLAnchorElement.js': [[
    "this[PropertySymbol.window].open(href, this.target || '_self', features.join(','));",
    `if (this.hasAttribute('download')) return returnValue;
                const apart = event.metaKey || event.ctrlKey || event.button === 1;
                this[PropertySymbol.window].open(href, apart ? '_blank' : this.target || '_self',
                    features.join(','));`,
  ]],
  'event/EventTarget.js': [
    ["this.constructor.name !== 'EventTarget'", `/^(${handled.join('|')})\\d*$/
                    .test(this.constructor.name)`],
    [listeners_here, `if (options.signal?.aborted || listener == null) return;\n        ${
      listeners_here}`],
    [
      '                this.removeEventListener(type, listener);\n' +
        '            });\n        }\n    }',
      '                this.removeEventListener(type, listener, options);\n' +
        '            });\n        }\n    }',
    ],
    [removing, `    removeEventListener(type, listener, options) {
        const phase = (typeof options === 'boolean' ? options : options?.capture)
            ? 'capturing' : 'bubbling';
        const there = this[PropertySymbol.listeners][phase].get(type);
        const at = there ? there.indexOf(listener) : -1;
        if (at !== -1) {
            there.splice(at, 1);
            this[PropertySymbol.listenerOptions][phase].get(type).splice(at, 1);
        }
    }
    __heard() {
        const { bubbling, capturing } = this[PropertySymbol.listeners];
        return [...bubbling, ...capturing].map(([type, all]) => [type, all.length]);
    }
    removeEventListenerAny(type, listener) {`],
    [
      '                    this.removeEventListener(event.type, listener);',
      '                    this.removeEventListener(event.type, listener, options);',
    ],
  ],
}

const outside = ['__now', '__date_now', '__held', '__built_in', '__changed', '__selectors'] as const

export type DomModule = typeof import('happy-dom')
export type PageWindow = HappyWindow & Record<string, any>

export const time = { now: () => 0, date_now: () => 0 }

export function time_stop(): void {
  const [now, date_now] = [time.now(), time.date_now()]
  time.now = () => now
  time.date_now = () => date_now
}

const of_language = new RegExp(`^(${[
  String.raw`Array|ArrayBuffer|BigInt.*|Boolean|DataView|Error|\w+Error|Float\d+Array|Function|`,
  String.raw`Infinity|Int\d+Array|Intl|JSON|Map|Math|NaN|Number|Object|Promise|Proxy|Reflect|`,
  String.raw`RegExp|Set|String|Symbol|Uint\w+Array|WeakMap|WeakRef|WeakSet|eval|undefined|`,
  String.raw`decodeURI\w*|encodeURI\w*|escape|unescape|isFinite|isNaN|parseFloat|parseInt`,
].join('')})$`)
const built_in = Object.getOwnPropertyNames(globalThis).filter((name) => of_language.test(name))

export const dom_changes = (window: PageWindow | undefined): number =>
  window?.__changes ?? 0

const folder = fs.realpathSync(path.join(root, 'node_modules/happy-dom/lib'))

export async function dom_text(): Promise<string> {
  const seen = new Set<string>()
  const packed = await build({
    entryPoints: [path.join(folder, 'index.js')],
    absWorkingDir: root,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'esnext',
    write: false,
    logLevel: 'silent',
    define: { 'performance.now': '__now', 'Date.now': '__date_now', WeakRef: '__Held' },
    plugins: [{
      name: 'as-a-browser',
      setup(packing) {
        packing.onLoad({ filter: /happy-dom\/lib\/.*\.js$/ }, ({ path: file }) => {
          const name = path.relative(folder, file)
          const passed = passages[name]
          let code = fs.readFileSync(file, 'utf8')
          for (const [from, to] of passed ?? []) {
            assert(code.split(from).length === 2, `${name} reads as it did: ${from.slice(0, 60)}`)
            code = code.replace(from, () => to)
          }
          if (passed !== undefined) seen.add(name)
          return { contents: code, loader: 'js' }
        })
      },
    }],
  })
  assert(seen.size === Object.keys(passages).length, 'each changed file was packed')
  return packed.outputFiles[0]!.text
}

export function dom_module(text: string): DomModule {
  const module = { exports: {} }
  const module_run = new Function('module', 'exports', 'require', '__Held', ...outside,
    `${text}\n//# sourceURL=happy-dom.js`)
  class Held<T> {
    constructor(private readonly value: T) {}
    deref(): T { return this.value }
  }
  module_run(module, module.exports, createRequire(path.join(folder, 'index.js')), Held,
    () => time.now(), () => time.date_now(), (value: unknown) => new Held(value), built_in,
    (window?: PageWindow) => {
      if (window) window.__changes = (window.__changes ?? 0) + 1
    }, selectors_fill_in)
  const dom = module.exports as DomModule
  elements_fill_in(dom)
  return dom
}
