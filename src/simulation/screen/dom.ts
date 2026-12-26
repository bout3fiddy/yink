// The document a page is drawn in: happy-dom, packed like Yink itself, so that it takes the time
// from the run and never from the computer the run is made on. A few places where it does
// otherwise than a browser are put right here, each a passage of the pinned source.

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

// The browser's own things, besides all of a document, that call what is put in `on…`.
const handled = [
  'AbortSignal', 'FileReader', 'MediaQueryList', 'MediaStream', 'MediaStreamTrack',
  'PermissionStatus', 'RemotePlayback', 'Screen', 'ScreenDetails', 'TextTrack', 'TextTrackCue',
  'TextTrackList',
]

const passages: Record<string, readonly Passage[]> = {
  // Its own copy of every built-in, in a context of its own, costs more than the page. The page's
  // text is given the run's built-ins by name.
  'window/BrowserWindow.js': [[
    '            VM.createContext(this);',
    '            for (const name of __built_in) this[name] = globalThis[name];\n' +
      '            return;',
  ]],
  // It kept every window there ever was in a list of its own, and with a window the page in it and
  // the whole run. Here a window that nothing else holds is let go.
  'window/WindowBrowserContext.js': [
    ['.browserFrames] = new Map()', '.browserFrames] = new WeakMap()'],
    ['.get(this.#window[PropertySymbol.internalId])', '.get(this.#window)'],
    ['.set(window[PropertySymbol.internalId], browserFrame)', '.set(window, browserFrame)'],
    ['.delete(window[PropertySymbol.internalId])', '.delete(window)'],
  ],
  // A page that watches is told, whether or not the runtime has collected what it holds.
  'mutation-observer/MutationObserverListener.js': [[
    'new WeakRef(this.#listenerCallback)', '__held(this.#listenerCallback)',
  ]],
  // Everything of an element that a selector can ask for goes through here when it changes.
  'nodes/node/Node.js': [[
    '    [PropertySymbol.clearCache]() {',
    '    [PropertySymbol.clearCache]() {\n        __changed(this[PropertySymbol.window]);',
  ]],
  // An animation called off rejects what waits for its end, and a browser counts that as heard.
  'animation/Animation.js': [[
    'this.#rejectFinished?.(', 'this.finished.catch(() => {});\n        this.#rejectFinished?.(',
  ]],
  // Motions run by the page's own clock.
  'animation/DocumentTimeline.js': [
    ['this.#originTime = options.originTime ?? 0;', `this.#originTime = options.originTime ?? 0;
        this.clock = options.clock;`],
    ['performance.now()', '(this.clock()?.performance.now() ?? 0)'],
  ],
  'nodes/document/Document.js': [[
    'new DocumentTimeline()', 'new DocumentTimeline({ clock: () => this[PropertySymbol.window] })',
  ]],
  // Its search is done anew by `selectors.ts`.
  'query-selector/QuerySelector.js': [
    ["import SelectorParser from './SelectorParser.js';",
      "import SelectorParser from './SelectorParser.js';\n" +
        "import SelectorItem from './SelectorItem.js';"],
    ['//# sourceMappingURL=QuerySelector.js.map',
      '__selectors(QuerySelector, SelectorParser, SelectorItem, NodeList, PropertySymbol);'],
  ],
  // Of what an element has to hold, all the steps to it count, and not the first alone.
  'query-selector/SelectorItem.js': [[
    "            case 'has':\n", `            case 'has':
                if (pseudo.arguments && pseudo.arguments[0] !== '+') {
                    const within = pseudo.arguments.split(/,(?![^(]*\\))/)
                        .map((one) => ':scope ' + one.trim()).join(',');
                    return element.querySelector(within) ? { priorityWeight: 10 } : null;
                }\n`,
  ]],
  // The run brings pictures itself (`elements.ts`).
  'nodes/html-image-element/HTMLImageElement.js': [[
    "        if (attribute[PropertySymbol.name] === 'src') {\n",
    `        if (attribute[PropertySymbol.name] === 'src') {
            const page = this[PropertySymbol.window].__page;
            if (page) return page.picture_load(this, attribute[PropertySymbol.value]);\n`,
  ]],
  // What a frame holds is run by the run as well (`frames.ts`).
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
  // Pressed with this key held, or with the wheel of a mouse, a link opens in a tab of its own. One
  // that is there to save a file leads nowhere.
  'nodes/html-anchor-element/HTMLAnchorElement.js': [[
    "this[PropertySymbol.window].open(href, this.target || '_self', features.join(','));",
    `if (this.hasAttribute('download')) return returnValue;
                const apart = event.metaKey || event.ctrlKey || event.button === 1;
                this[PropertySymbol.window].open(href, apart ? '_blank' : this.target || '_self',
                    features.join(','));`,
  ]],
  'event/EventTarget.js': [
    // Only of the browser's own things is `on…` called for an event. One the page made calls its
    // own, and was told everything twice.
    ["this.constructor.name !== 'EventTarget'", `/^(${handled.join('|')})\\d*$/
                    .test(this.constructor.name)`],
    // One that is called off already is never told.
    [listeners_here, `if (options.signal?.aborted || listener == null) return;\n        ${
      listeners_here}`],
    [
      '                this.removeEventListener(type, listener);\n' +
        '            });\n        }\n    }',
      '                this.removeEventListener(type, listener, options);\n' +
        '            });\n        }\n    }',
    ],
    // The same function may be told twice, on the way in and on the way out: only one goes.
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
    // How many listeners it has of each kind, for whoever looks for ones left behind.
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

// What it reads the time from: the page that runs now.
export const time = { now: () => 0, date_now: () => 0 }

// The page that ran last is gone. It is held by nothing that outlives its run.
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

// How often anything changed in the document of a page. While it stays, so does all that is worked
// out of it.
export const dom_changes = (window: PageWindow | undefined): number =>
  window?.__changes ?? 0

// Its real place: the packer names files by that, also where the folder is a link.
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
