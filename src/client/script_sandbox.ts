// Where a board script runs: a worker inside a frame that has no origin of its own. The frame
// is sandboxed, so it has none of the page's storage or address and cannot reach its
// document; its content policy allows no network at all, and the worker inherits it. The
// script itself runs only in the worker, which has no document to navigate and no window to
// open. A loop that never ends holds up the worker and nothing else, and stopping a script
// removes the frame and everything in it.
//
// The frame only relays: the worker and the page speak in the messages `board_script.ts`
// checks, and the page trusts a message only when it comes from the frame it made.
//
// The same harness and program run on the Mac when an agent tries a script before it goes on
// the board (`cli/script_try.ts`), with nothing between them and the Mac.

import { assert } from '../shared/assert'
import { script_request_read, type ScriptRequest } from '../shared/board_script'

// What a script calls. Run in the worker, before the script.
const worker_api = (sketch: boolean) => `
const handlers = { tap: [], scene: [], drag: [] }
const calls = new Map()
let call_next = 1
const send = (message) => self.postMessage(message)
const board = Object.freeze({
  on(name, handler) {
    const known = handlers[name] && typeof handler === 'function'
    if (!known) throw new Error('board.on: tap, scene or drag')
    handlers[name].push(handler)
  },
  hide: (ids) => send({ kind: 'hide', ids: [].concat(ids) }),
  show: (ids) => send({ kind: 'show', ids: [].concat(ids) }),
  look: (ids, line) => send({ kind: 'look', ids: [].concat(ids), line }),
  grab: (ids) => send({ kind: 'grab', ids: [].concat(ids) }),
  ${sketch ? "paths: (paths) => send({ kind: 'paths', paths })," : ''}
  pose: (poses) => send({ kind: 'pose', poses: [].concat(poses) }),
  label: (id, text) => send({ kind: 'label', id, text: text == null ? null : String(text) }),
  choose: (control, value) => send({ kind: 'choose', control, value }),
  tone(tone) {
    const { hz, at, gain, wave } = tone || {}
    send({ kind: 'tone', tone: { hz, at, for: (tone || {}).for, gain, wave } })
  },
  hush: () => send({ kind: 'hush' }),
  end: () => send({ kind: 'end' }),
  edit(edit) {
    const call = call_next++
    send({ kind: 'edit', call, edit })
    return new Promise((resolve) => calls.set(call, resolve))
  },
})
const failed = (error) =>
  send({ kind: 'failed', message: String(error && error.message || error) })
const caught = (done) => {
  if (done && typeof done.then === 'function') done.then(undefined, failed)
}
self.addEventListener('error', (event) => failed(event.message))
self.addEventListener('unhandledrejection', (event) => failed(event.reason))
self.addEventListener('message', (event) => {
  const { kind, call, result, name, detail } = event.data || {}
  if (kind === 'answer' && calls.has(call)) { calls.get(call)(result); calls.delete(call) }
  if (kind === 'event' && handlers[name]) {
    for (const handler of handlers[name]) {
      try { caught(handler(detail)) } catch (error) { failed(error) }
    }
  }
})
`

export const harness = worker_api(false)

const policy = [
  "default-src 'none'",
  "script-src 'unsafe-inline' blob:",
  'worker-src blob:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

// What the worker runs: the harness, then the script, then word that it is ready to hear.
export function script_program(source: string, sketch = false): string {
  assert(typeof source === 'string', 'a script is text')
  const run = `try {\n${source}\n} catch (error) { failed(error) }`
  return `${worker_api(sketch)}\n${run}\nsend({ kind: 'ready' })\n`
}

// The frame's document: it starts the worker on the script and passes messages both ways.
export function sandbox_document(source: string, sketch = false): string {
  const program = script_program(source, sketch)

  // Carried as JSON inside a script element: no text of the script can end the element.
  const carried = JSON.stringify(program).replace(/</g, '\\u003c')
  const relay = `
const program = new Blob([${carried}], { type: 'text/javascript' })
const worker = new Worker(URL.createObjectURL(program))
const up = (message) => parent.postMessage(message, '*')
worker.onmessage = (event) => up(event.data)
worker.onerror = (event) => up({ kind: 'failed', message: String(event.message) })
addEventListener('message', (event) => {
  if (event.source === parent) worker.postMessage(event.data)
})
`
  assert(!carried.includes('</'), 'the script cannot close its element')
  return (
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}">` +
    `<script>${relay}</script>`
  )
}

export type SandboxEvent =
  | { readonly kind: 'event'; readonly name: 'tap' | 'scene' | 'drag'; readonly detail: unknown }
  | { readonly kind: 'answer'; readonly call: number; readonly result: unknown }

const waiting_max = 64
type Inbox =
  | { phase: 'loading'; queue: SandboxEvent[] }
  | { phase: 'ready' | 'closed' }

// One running script. 'heard' is given each request the page understands.
export class Sandbox {
  private readonly frame: HTMLIFrameElement
  private readonly listen: (event: MessageEvent) => void
  private inbox: Inbox = { phase: 'loading', queue: [] }

  constructor(source: string, heard: (request: ScriptRequest) => void, sketch = false) {
    assert(typeof heard === 'function', 'someone hears the script')
    this.frame = document.createElement('iframe')
    this.frame.setAttribute('sandbox', 'allow-scripts')
    this.frame.setAttribute('aria-hidden', 'true')
    this.frame.tabIndex = -1
    this.frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden'
    this.frame.srcdoc = sandbox_document(source, sketch)
    this.listen = (event) => {
      if (this.inbox.phase === 'closed' || event.source !== this.frame.contentWindow) return

      if ((event.data as { kind?: unknown } | null)?.kind === 'ready') return this.ready()

      const request = script_request_read(event.data)

      if (request !== null) heard(request)
    }
    window.addEventListener('message', this.listen)
    document.body.append(this.frame)
  }

  tell(event: SandboxEvent): void {
    assert(event.kind === 'event' || event.kind === 'answer', 'the page says two things')

    if (this.inbox.phase === 'closed') return

    if (this.inbox.phase === 'loading') {
      const { queue } = this.inbox
      // Only the newest scene is worth keeping while the script starts. It keeps the place
      // of the one it replaces: a tap told after a scene is still heard after it.
      const scene = (held: SandboxEvent) => held.kind === 'event' && held.name === 'scene'
      const at = scene(event) ? queue.findIndex(scene) : -1

      if (at >= 0) queue[at] = event
      else {
        if (queue.length === waiting_max) queue.shift()
        queue.push(event)
      }

      return
    }

    // The frame has no origin to name. It holds nothing the script may not see.
    this.frame.contentWindow?.postMessage(event, '*')
  }

  private ready(): void {
    if (this.inbox.phase !== 'loading') return
    const { queue } = this.inbox
    this.inbox = { phase: 'ready' }
    assert(queue.length <= waiting_max, 'waiting for a worker takes bounded space')

    for (const event of queue) this.tell(event)
  }

  stop(): void {
    if (this.inbox.phase === 'closed') return
    this.inbox = { phase: 'closed' }
    window.removeEventListener('message', this.listen)
    this.frame.remove()
    assert(!this.frame.isConnected, 'a stopped script has no frame')
  }
}
