import type { Page } from '../../screen/page'
import { settled } from '../../world/run'
import type { World } from '../../world/world'

export type Outcome = 'as it was' | 'refused' | 'lost'
export type Asked = {
  readonly method: string
  readonly path: string
  outcome: Outcome
  readonly after: number
  readonly go: () => void
  gone: boolean
}

const beside = new RegExp('\\/(telemetry|follow|autosend|features|status|held|version|latest|' +
  'multiplayer/chat)\\b|\\.(svg|png|woff2|css)$')

const no = () => new Response(JSON.stringify({ code: 'busy', message: 'This did not work.' }),
  { status: 503, headers: { 'content-type': 'application/json' } })

export class HeldBack {
  readonly all: Asked[] = []
  taken = ''
  changes = false
  doing = 0
  holds = false

  private readonly microphone_back: () => void

  constructor(
    readonly world: World, readonly page: Page,
    readonly outcomes: readonly Outcome[],
  ) {
    page.failing = (request, send) => this.asked(request, send)
    this.microphone_back = this.microphone_held()
  }

  private microphone_held(): () => void {
    const { mediaDevices } = this.page.window.navigator as unknown as
      { mediaDevices?: Pick<MediaDevices, 'getUserMedia'> }
    if (mediaDevices === undefined) return () => {}
    const given = mediaDevices.getUserMedia
    mediaDevices.getUserMedia = async (wanted) => {
      this.changes = true
      if (!this.holds) return given.call(mediaDevices, wanted)
      const outcome = this.outcomes[this.doing]! === 'refused' ? 'refused' : 'as it was'
      const gate = Promise.withResolvers<void>()
      this.all.push({ method: 'asks for', path: 'the microphone', outcome, after: this.doing,
        gone: false, go: gate.resolve })
      await gate.promise
      if (outcome === 'as it was') return given.call(mediaDevices, wanted)
      const { DOMException: Refusal } = this.page.window
      throw new Refusal('The microphone is not given.', 'NotAllowedError')
    }
    return () => {
      mediaDevices.getUserMedia = given
    }
  }

  waited(after: number): Asked[] {
    return this.all.filter((one) => one.after === after && !beside.test(one.path))
  }

  private async asked(request: Request, send: () => Promise<Response>): Promise<Response> {
    const path = new URL(request.url).pathname
    const { method, signal } = request
    this.changes ||= method !== 'GET' && !beside.test(path)
    const sent = method === 'GET' ? '' : await request.clone().text()
    if (signal.aborted) throw signal.reason
    const own = request.url.startsWith('blob:')
    const outcome = !this.holds || own || beside.test(path) || path.endsWith('.js')
      ? 'as it was' : this.outcomes[this.doing]!
    const answer = outcome === 'refused' ? Promise.resolve(no()) : send()
    if (outcome !== 'refused') void answer.then((given) => this.taken_note(sent, given), () => {})
    if (!this.holds) return answer
    answer.catch(() => {})
    const gate = Promise.withResolvers<void>()
    const named = own ? 'a file' : path.replace(/[0-9a-f]{12,}/g, '…')
    const one: Asked = { method, path: named, outcome,
      after: this.doing, gone: false, go: gate.resolve }
    this.all.push(one)
    answer.then(({ ok }) => {
      if (!ok && one.outcome === 'as it was') one.outcome = 'refused'
    }, () => {})
    signal.addEventListener('abort', () => {
      one.gone = true
      gate.reject(signal.reason)
    }, { once: true })
    await gate.promise
    if (outcome === 'lost') throw new TypeError('Load failed')
    return answer
  }

  private taken_note(sent: string, { ok, status }: Response): void {
    if (ok || status === 401 || status === 403) this.taken += sent
  }

  async let_go(
    order: readonly number[], pause_ms: number, look: () => unknown,
  ): Promise<void> {
    this.holds = false
    for (const after of order) {
      for (const one of this.all) if (one.after === after) one.go()
      await settled(this.world, pause_ms)
      look()
    }
  }

  get made_good(): boolean {
    return this.all.every((one, at) => one.outcome === 'as it was' || one.gone ||
      beside.test(one.path) ||
      this.all.some((more, later) => later > at && more.path === one.path &&
        more.method === one.method && more.outcome === 'as it was'))
  }

  end(): void {
    this.holds = false
    for (const one of this.all) one.go()
    this.page.failing = null
    this.microphone_back()
  }
}
