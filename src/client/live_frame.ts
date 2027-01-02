import {
  live_data_bytes_max,
  live_message,
  live_event_budget,
  live_source_bytes_max,
  live_source_too_large,
  type LiveMessage,
} from './live_frame_messages'
import { compile_error, live_compile } from './live_compile'

declare const __LIVE_RUNTIME__: string
declare const __LIVE_STYLE__: string

export { live_source_bytes_max, live_source_too_large, live_data_bytes_max, type LiveMessage }

const start_ms_max = 10_000
const sessions = new WeakMap<HTMLIFrameElement, () => void>()

export function live_shell(key: string, encoded: string): string {
  const policy = [
    "default-src 'none'",
    "script-src 'nonce-" + key + "'",
    "style-src 'unsafe-inline'",
    'font-src data:',
    'img-src data:',
    'frame-src data:',
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ')
  return '<!doctype html><meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
    '<script nonce="' + key + '">addEventListener("securitypolicyviolation", () => ' +
    'parent.postMessage({kind:"error",key:"' + key +
    '",message:"This preview cannot open another page."}, "*"))</script>' +
    '<style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style>' +
    '<iframe title="Component" sandbox="allow-scripts" referrerpolicy="no-referrer" ' +
    'src="data:text/html;base64,' + encoded + '"></iframe>'
}

function live_compiler_script(): string {
  const runtime = typeof __LIVE_RUNTIME__ === 'string' ? __LIVE_RUNTIME__ : ''
  const style = typeof __LIVE_STYLE__ === 'string' ? __LIVE_STYLE__ : ''
  return `const policy = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'font-src data:',
  'img-src data:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')
function base64(text) {
  const bytes = new TextEncoder().encode(text)
  let result = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    result += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(result)
}
const runtime = ${JSON.stringify(runtime)}
const style = ${JSON.stringify(style)}
onmessage = ({ data: { code, data, key } }) => {
  try {
    const compiled = JSON.stringify(code).replace(/</g, '\\\\u003c')
    const input = JSON.stringify(data).replace(/</g, '\\\\u003c')
    const html = '<!doctype html><meta charset="utf-8">' +
      '<meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
      '<meta name="referrer" content="no-referrer">' +
      '<style>' + style + '</style><div id="root"></div>' +
      '<script nonce="' + key + '">' + runtime + '\\n' +
      'YinkLive.start(' + compiled + ',JSON.parse(' + input + '),"' + key + '")</script>'
    postMessage({ document: base64(html) })
  } catch (error) {
    postMessage({ error: String(error && error.message || error) })
  }
}
`
}

function input_text(source: string, data: unknown): string {
  const encoder = new TextEncoder()
  if (encoder.encode(source).length > live_source_bytes_max) {
    throw Error(live_source_too_large)
  }
  const input = JSON.stringify(data)
  if (input === undefined || encoder.encode(input).length > live_data_bytes_max) {
    throw Error('Use JSON data of 8 KiB or less.')
  }
  return input
}

function run_key() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function early_message(
  data: unknown,
  key: string,
  ready: boolean,
  captured: boolean,
  take: () => boolean,
): 'drop' | 'excess' | null {
  const raw = data as { kind?: unknown; key?: unknown } | null
  if (raw?.key !== key) return null
  if (raw.kind === 'ready') return ready ? 'drop' : null
  if (raw.kind !== 'still') return null
  if (!ready || captured) return 'drop'
  return take() ? null : 'excess'
}

export function live_frame(
  frame: HTMLIFrameElement,
  source: string,
  notify: (message: LiveMessage) => void,
  data: unknown = {},
): () => void {
  sessions.get(frame)?.()
  const key = run_key()
  let worker: Worker | undefined
  let ready = false
  let captured = false
  const take = live_event_budget()
  function stop() {
    if (sessions.get(frame) !== stop) return
    sessions.delete(frame)
    clearTimeout(timer)
    worker?.terminate()
    window.removeEventListener('message', listen)
    frame.srcdoc = ''
  }
  function fail(message: string) {
    if (sessions.get(frame) !== stop) return
    stop()
    const safe = live_message({ kind: 'error', message, key }, key)
    notify(safe?.kind === 'error' ? safe : { kind: 'error', message: 'The component failed.' })
  }
  function listen(event: MessageEvent) {
    if (event.origin !== 'null' || sessions.get(frame) !== stop || !event.source) return
    const outer = frame.contentWindow
    if (!outer || (event.source !== outer[0] && event.source !== outer)) return
    const early = early_message(event.data, key, ready, captured, take)
    if (early === 'drop') return
    if (early === 'excess') return fail('Too many component events.')
    const msg = live_message(event.data, key)
    if (!msg) return
    if (msg.kind === 'error') return fail(msg.message)
    if (event.source === outer) return
    if (msg.kind === 'ready') {
      clearTimeout(timer)
      ready = true
    } else if (msg.kind === 'still') {
      captured = true
    } else {
      if (!ready) return
      if (!take()) return fail('Too many component events.')
    }
    notify(msg)
  }
  sessions.set(frame, stop)
  const timer = setTimeout(() => fail('The preview took too long to open.'), start_ms_max)
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.referrerPolicy = 'no-referrer'
  window.addEventListener('message', listen)
  let input: string

  try {
    input = input_text(source, data)
  } catch (error) {
    queueMicrotask(() => fail(error instanceof Error ? error.message : 'Could not open preview.'))
    return stop
  }

  worker = live_start(key, source, input, (document) => {
    if (sessions.get(frame) !== stop) return
    frame.srcdoc = live_shell(key, document)
  }, (message) => fail(message))
  return stop
}

function live_start(
  key: string, source: string, input: string,
  done: (document: string) => void, told: (message: string) => void,
): Worker | undefined {
  let worker: Worker | undefined

  try {
    const blob = new Blob([live_compiler_script()], { type: 'text/javascript' })
    worker = new Worker(URL.createObjectURL(blob))
    worker.onerror = () => told('Could not start the local compiler.')
    worker.onmessage = ({ data: result }) => {
      worker?.terminate()
      worker = undefined
      if (result.error) return told(result.error)
      done(result.document)
    }
    try {
      worker.postMessage({ code: live_compile(source), data: input, key })
    } catch (error) {
      queueMicrotask(() => told(compile_error(error)))
    }
  } catch (error) {
    queueMicrotask(() => told(error instanceof Error ? error.message : 'Could not open preview.'))
  }

  return worker
}
