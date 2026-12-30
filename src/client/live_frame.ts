import {
  live_data_bytes_max,
  live_message,
  live_event_budget,
  live_source_bytes_max,
  live_source_too_large,
  type LiveMessage,
} from './live_frame_messages'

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
  try {
    const input = input_text(source, data)
    worker = new Worker(new URL('./live_compile_worker.ts', import.meta.url), { type: 'module' })
    worker.onerror = () => fail('Could not start the local compiler.')
    worker.onmessage = ({ data: result }) => {
      if (sessions.get(frame) !== stop) return
      worker?.terminate()
      worker = undefined
      if (result.error) return fail(result.error)
      frame.srcdoc = live_shell(key, result.document)
    }
    worker.postMessage({ source, data: input, key })
  } catch (error) {
    queueMicrotask(() => fail(error instanceof Error ? error.message : 'Could not open preview.'))
  }
  return stop
}
