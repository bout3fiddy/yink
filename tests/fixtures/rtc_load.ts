// On demand only. Measure a real edit acknowledgement during a verified image transfer.
import { execFileSync } from 'node:child_process'
import { expect, type Page } from '@playwright/test'

type Push = { sent: number; clock: number; ack?: number }
type Trial = { edits: Push[]; connections: number }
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
          if (item.type === 'push' && item.diff && Object.values(item.diff).some(put)) {
            state.edits.push({ sent: performance.now(), clock: item.clientClock })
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

// Darwin reports cumulative process CPU in hundredths. Sum only this temporary host
// and its Rust helper. Do not mix in the runner, Playwright, or either browser.
export function cpu_ms(host: number, adapter: string) {
  const ids = [host]
  if (adapter === 'rust') {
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

export async function loaded_edit(page: Page, picture: Image, i: number) {
  const start = await page.evaluate(() => window.transportTrial.edits.length)
  await page.mouse.move(160, 240 + 37 * i)
  const pending = page.evaluate(async (file) => {
    const begin = performance.now()
    const result = await fetch(file.path, { cache: 'no-store' })
    const bytes = await result.arrayBuffer()
    const finish = performance.now()
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    const hash = [...digest].map((x) => x.toString(16).padStart(2, '0')).join('')
    if (hash !== file.hash || file.bytes !== bytes.byteLength) throw Error('Wrong image')
    return { begin, finish }
  }, picture)
  await page.mouse.down()
  await page.mouse.move(260, 260 + 37 * i, { steps: 4 })
  await page.mouse.up()
  const { begin, finish } = await pending
  await page.waitForFunction((index) => {
    return window.transportTrial.edits[index]?.ack !== undefined
  }, start)
  const result = await page.evaluate(({ start, begin, finish }) => {
    const { sent, ack } = window.transportTrial.edits[start]!
    const overlap = begin <= sent && sent < finish
    return { transfer_ms: finish - begin, ack_ms: ack! - sent, overlap }
  }, { start, begin, finish })
  expect(result.overlap).toBe(true)
  return result
}
