// What an answer of the board says, held against what the run knows by itself, whatever was asked.

import qrcode from 'qrcode-generator'
import type { Program } from '../outside/program'
import type { World } from './world'

// Nothing in Yink has so little room that it is full after fewer.
const few = 3
const small_body_max = 4000
const levels = ['L', 'M', 'Q', 'H'] as const

// A code to be read with a camera, row by row, and the address beside it that it is made of.
const with_code = /"url":"([^"\\]+)","modules":(\["[01"\],[]+\])/

function codes_of(url: string): string[] {
  return levels.map((level) => {
    const code = qrcode(0, level)
    code.addData(url)
    code.make()
    const all = Array.from({ length: code.getModuleCount() }, (_, at) => at)
    return JSON.stringify(all.map((row) =>
      all.map((column) => code.isDark(row, column) ? '1' : '0').join('')))
  })
}

// Who asks to be told of the next change is answered when there is one, or after a while. So often
// in a row at once with the same, they were not. One who called the last one off never read it.
const waits = /[?&]wait=1\b/
const at_once_ms = 1000
// Who asks again only after longer than this had a reason to: the board began anew, say.
const in_a_row_ms = 10_000
const at_once_max = 6
const goes_on = /^(page|yink)\b/

type Asked = { readonly ms: number; readonly signal: AbortSignal }
type Waited = {
  readonly asked: Asked; readonly text: string; readonly times: number; readonly ms: number
}

class Waits {
  private readonly asks = new WeakMap<object, Asked>()
  private readonly last = new Map<string, Waited>()

  constructor(private readonly world: World) {}

  asked(about: object, { url, method, signal }: Request): void {
    // What is sent waits for what comes of itself.
    if (method !== 'GET' || !waits.test(url)) return
    this.asks.set(about, { ms: this.world.clock.elapsed_ms(), signal })
  }

  answered(about: { url: string; method: string }, asker: string, text: string): void {
    const asked = this.asks.get(about)
    if (asked === undefined) return
    this.asks.delete(about)
    const key = `${asker} ${about.url}`
    const before = this.last.get(key)
    const ms = this.world.clock.elapsed_ms()
    const again = before?.text === text && !before.asked.signal.aborted &&
      ms - asked.ms < at_once_ms && asked.ms - before.ms < in_a_row_ms
    const now = { asked, text, times: again ? before.times + 1 : 1, ms }
    this.last.set(key, now)
    if (now.times !== at_once_max) return
    const { pathname } = new URL(about.url)
    this.world.finding('nothing goes round without a pause', `does not wait: ${pathname}`,
      `Asked to wait for a change, the board answers ${at_once_max} times at once with the same.`,
      `${about.url}\n${text.slice(0, 500)}`)
  }
}

export function answers_watch(world: World): void {
  const { network } = world
  const { on_sent, on_request } = network
  const waiting = new Waits(world)
  // How often each address was asked for something and did it.
  const done = new Map<string, number>()
  // Several addresses may fill one place: what it holds is in its name, and in theirs.
  const filled = (address: string, full: string) => {
    const holds = full.replace(/s?_full$/, '')
    return [...done].reduce((all, [one, count]) =>
      one === address || one.includes(holds) ? all + count : all, 0)
  }
  const small = new WeakSet<object>()
  const codes = new Map<string, readonly string[]>()
  network.on_request = (from, request, about) => {
    if (Number(request.headers.get('content-length') ?? 0) < small_body_max) small.add(about)
    waiting.asked(about, request)
    on_request?.(from, request, about)
  }
  network.on_sent = (to, about, bytes) => {
    on_sent?.(to, about, bytes)
    if (about.to !== world.server || about.status === null) return
    const address = `${about.method} ${new URL(about.url).pathname}`
    if (bytes.length === 0) {
      if (about.status < 300) done.set(address, (done.get(address) ?? 0) + 1)
      return
    }
    const text = typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf8')
    const { name, pid } = to.owner as Program
    // What a step asks by itself goes on from no answer, also by the way through the board.
    if (about.status === 200 && goes_on.test(name)) waiting.answered(about, String(pid), text)
    const [, full] = about.status < 400 ? [] : /"code":"(\w+_full)"/.exec(text) ?? []
    if (full !== undefined && small.has(about) && filled(address, full) < few) {
      world.finding('a limit is said, and holds for nobody else', `full too soon: ${full}`,
        `The board says that there is no more room, though hardly any were asked for: ${full}`,
        `${address}, done ${filled(address, full)} times before\n${text.slice(0, 500)}`)
    }
    const [, url, modules] = with_code.exec(text) ?? []
    if (url === undefined || modules === undefined) return
    const all = codes.get(url) ?? codes_of(url)
    codes.set(url, all)
    if (all.includes(modules)) return
    world.finding('what is said twice is the same', `a code that says another address: ${address}`,
      'A code to be read with a camera does not say the address that stands beside it.', url)
  }
}
