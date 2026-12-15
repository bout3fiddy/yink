// On demand only. Measure a real edit acknowledgement during a verified image transfer.
import { execFileSync } from 'node:child_process'
import { expect, type Page } from '@playwright/test'

type Push = { id: string; sent: number; clock: number; ack?: number }
type Ink = { id: string; ms: number }
type Transfer = { begin: number; finish: number }
type Trial = { edits: Push[]; connections: number; ink?: Ink; pending?: Promise<Transfer> }
declare global { interface Window { transportTrial: Trial } }

export function watch_edits() {
  const state: Trial = window.transportTrial = { edits: [], connections: 0 }
  window.WebSocket = new Proxy(window.WebSocket, {
    construct(target, args) {
      const ws: WebSocket = Reflect.construct(target, args)
      if (new URL(ws.url).pathname !== '/sync') return ws
      state.connections++
      const send = ws.send.bind(ws)
      ws.send = (text) => {
        if (typeof text === 'string' && text.startsWith('{')) {
          const item = JSON.parse(text)
          const put = (op: unknown) =>
            Array.isArray(op) && op[0] === 'put' && op[1]?.type === 'draw'
          if (item.type === 'push' && item.diff) {
            const id = Object.keys(item.diff).find((key) => put(item.diff[key]))
            if (id) state.edits.push({ id, sent: performance.now(), clock: item.clientClock })
          }
        }
        send(text)
      }
      ws.addEventListener('message', (event) => {
        if (typeof event.data !== 'string' || !event.data.startsWith('{')) return
        const msg = JSON.parse(event.data)
        for (const item of msg.type === 'data' ? msg.data : [msg]) {
          if (item.type !== 'push_result' || item.action !== 'commit') continue
          const one = state.edits.find((e) => e.clock === item.clientClock)
          if (one) one.ack = performance.now()
        }
      })
      return ws
    },
  })
}

// First paint opportunity with a new stroke path. Arm before the fetch so neither the
// DOM scan nor an extra trip to the test process delays the input. No layout reads.
export function arm_ink() {
  const state = window.transportTrial
  delete state.ink
  const selector = '.surface .tl-shape[data-shape-type="draw"]'
  const shapes = () => Array.from(document.querySelectorAll<HTMLElement>(selector))
  const previous = new Set(shapes().map((shape) => shape.dataset.shapeId))
  window.addEventListener('pointerdown', () => {
    // WebKit's synthetic event timestamp can be relative to a different origin.
    const start = performance.now()
    function frame() {
      for (const shape of shapes()) {
        const id = shape.dataset.shapeId
        if (!id || previous.has(id) || !shape.querySelector('path[d]:not([d=""])')) continue
        state.ink = { id, ms: performance.now() - start }
        return
      }
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }, { capture: true, once: true })
  return state.edits.length
}

// Darwin reports cumulative process CPU in hundredths. Sum only this temporary host
// and its Rust helper. Do not mix in the runner, Playwright, or either browser.
export function cpu_ms(host: number, adapter: string) {
  const ids = [host]
  if (adapter.startsWith('rust')) {
    const child = Number(execFileSync('pgrep', ['-P', String(host)], { encoding: 'utf8' }).trim())
    expect(Number.isInteger(child) && child > 0).toBe(true)
    ids.push(child)
  }
  return ids.reduce((total, pid) => {
    const raw = execFileSync('ps', ['-p', String(pid), '-o', 'time='], { encoding: 'utf8' })
    const seconds = raw.trim().split(':').reduce((n, value) => n * 60 + Number(value), 0)
    expect(Number.isFinite(seconds)).toBe(true)
    return total + Math.round(1000 * seconds)
  }, 0)
}

type Image = { path: string; hash: string; bytes: number }

// Arm the request in the same page before the real pointer goes down. Racing a second
// Playwright command against mouse.down could send the edit outside the transfer.
export function arm_transfer(file: Image) {
  async function load() {
    const begin = performance.now()
    const result = await fetch(file.path, { cache: 'no-store' })
    const bytes = await result.arrayBuffer()
    const finish = performance.now()
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    const hash = [...digest].map((x) => x.toString(16).padStart(2, '0')).join('')
    if (hash !== file.hash || file.bytes !== bytes.byteLength) throw Error('Wrong image')
    return { begin, finish }
  }
  const state = window.transportTrial
  delete state.pending
  window.addEventListener('pointerdown', () => {
    state.pending = load()
  }, { capture: true, once: true })
}

export async function loaded_edit(page: Page, picture: Image, i: number) {
  await page.mouse.move(160, 240 + 37 * i)
  await page.evaluate(arm_transfer, picture)
  const start = await page.evaluate(arm_ink)
  await page.mouse.down()
  await page.mouse.move(260, 260 + 37 * i, { steps: 4 })
  await page.mouse.up()
  const { begin, finish } = await page.evaluate(() => window.transportTrial.pending!)
  await page.waitForFunction((index) => {
    const state = window.transportTrial
    return state.ink !== undefined && state.edits[index]?.ack !== undefined
  }, start)
  const result = await page.evaluate(({ start, begin, finish }) => {
    const { id, sent, ack } = window.transportTrial.edits[start]!
    const ink = window.transportTrial.ink!
    if (ink.id !== id) throw Error('Wrong stroke')
    if (!Number.isFinite(ink.ms) || ink.ms < 0) throw Error('Invalid ink time')
    const overlap = begin <= sent && sent < finish
    return {
      transfer_ms: finish - begin, ack_ms: ack! - sent, ink_ms: ink.ms, overlap,
      before_ms: sent - begin, after_ms: finish - sent,
    }
  }, { start, begin, finish })
  expect(result.overlap, JSON.stringify(result)).toBe(true)
  return result
}
