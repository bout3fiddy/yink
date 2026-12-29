import type { TLRecord, TLStore } from '@tldraw/tlschema'
import { document_hash } from '../../shared/document_hash'
import type { Job } from '../outside/clock'
import type { Browser } from '../world/browser'
import type { World } from '../world/world'
import { Ledger, type Change, type RecordLike, type Write } from './ledger'
import type { PageOpen } from './page'
import { Window } from './window'

const idle_ms = 90_000
const sent_kept_max = 40

export type Screen = 'draw' | 'guest'

type StoreInside = TLStore & {
  atomic(run: () => void): void
  readonly historyAccumulator: { readonly _history: readonly unknown[] }
  addHistoryInterceptor(run: (entry: { changes: Change }, source: string) => void): void
}

type Split = { yours: Change; others: Change }
function change_split(change: Change, may: (record: RecordLike) => boolean): Split {
  const none = (): Change => ({ added: {}, updated: {}, removed: {} })
  const split = { yours: none(), others: none() }
  const side = (record: RecordLike) => may(record) ? split.yours : split.others
  for (const record of Object.values(change.added)) side(record).added[record.id] = record
  for (const pair of Object.values(change.updated)) side(pair[0]).updated[pair[0].id] = pair
  for (const record of Object.values(change.removed)) side(record).removed[record.id] = record
  return split
}

export class Pen {
  readonly window: Window
  board: string
  shown: string | null = null
  readonly sent: string[] = []
  kept: readonly Write[] = []
  kept_new: readonly string[] = []
  on_join: ((url: string, message: string) => void) | null = null
  private date_ms = 0
  readonly tools: Pick<typeof import('./page'), 'index_above' | 'points_pack'>
  private readonly make: typeof import('./page').page_open
  private opened: PageOpen
  private waiting: Write[] = []
  private readonly removed = new Set<string>()
  private idle: Job | null = null

  constructor(
    readonly name: string,
    private readonly world: World,
    readonly browser: Browser,
    readonly screen: Screen,
    board: string,
    private readonly ledger_of: (board: string) => Ledger,
    readonly tab: Map<string, string> = new Map(),
    readonly guest: { readonly id: string; readonly name: string } | null = null,
  ) {
    this.board = board
    this.window = new Window(world, browser, `/s/${board}`, tab)
    this.window.on_sent = (message, url) => {
      this.sent.push(message)
      if (message.startsWith('{"type":"connect"')) this.on_join?.(url, message)
      if (this.sent.length > sent_kept_max) this.sent.shift()
    }
    this.window.on_turn = () => this.look()
    const page = world.packs.pen.start(browser.program, '', this.window.names()) as
      typeof import('./page')
    this.tools = page
    this.make = page.page_open
    this.opened = this.open(board)
    this.touch()
  }

  private open(board: string): PageOpen {
    return this.make(this.screen, board, (store) => this.listen(store))
  }

  get there(): boolean {
    return this.window.there
  }

  get store(): TLStore | null {
    return this.opened.store()
  }

  get status() {
    return this.opened.status()
  }

  get clock_back(): boolean {
    return this.browser.computer.date_ms() < this.date_ms
  }

  waits(): string {
    return [
      !this.opened.connected() && 'not connected', !this.answered && 'not answered',
      !this.opened.whole() && 'not whole',
      !this.told && 'drawn and not yet told to its connection',
    ].filter(Boolean).join(', ')
  }

  why(): string {
    return [`${this.waits()}: ${this.opened.unanswered()}`, this.opened.why(), ...this.window.said]
      .join('\n')
  }

  private get told(): boolean {
    const store = this.store as StoreInside | null
    return store === null || store.historyAccumulator._history.length === 0
  }

  private get answered(): boolean {
    return this.opened.unanswered() === ''
  }

  get ready(): boolean {
    return this.there && this.opened.whole() && this.window.state === 'shown'
  }

  get settled(): boolean {
    return this.ready && this.opened.connected() && this.answered && this.told
  }

  private listen(store: TLStore): void {
    ;(store as StoreInside).addHistoryInterceptor(({ changes }, source) => {
      if (source === 'user') this.noted(changes)
    })
  }

  private noted(change: Change): void {
    const now_ms = this.world.clock.elapsed_ms()
    const { yours, others } = change_split(change, (record) => this.may(record, now_ms))
    const back = Object.values(yours.added).filter(({ id }) => this.removed.has(id))
    for (const { id } of back) delete yours.added[id]
    const again = Object.fromEntries(back.map((record) => [record.id, record]))
    this.ledger.note({ added: again, updated: {}, removed: {} }, this.name, now_ms, 'unknown')
    for (const id of Object.keys(yours.removed)) this.removed.add(id)
    this.waiting.push(...this.ledger.note(yours, this.name, now_ms))
    const { person } = this.browser
    const unsure = person.kind === 'removed' && person.allowed(this.board, now_ms)
    this.ledger.note(others, this.name, now_ms, unsure ? 'unknown' : 'refused')
  }

  private may(record: RecordLike, now_ms: number): boolean {
    const { person } = this.browser
    if (person.kind === 'you') return true
    if (person.kind !== 'guest' || !person.allowed(this.board, now_ms)) return false
    if (record.typeName === 'binding') return true
    const stamp = (record.meta as { guest?: { id?: string } } | undefined)?.guest
    return record.typeName === 'shape' && stamp?.id === this.guest?.id
  }

  get ledger(): Ledger {
    return this.ledger_of(this.board)
  }

  look(): void {
    this.date_ms = Math.max(this.date_ms, this.browser.computer.date_ms())
    if (this.waiting.length === 0 || !this.told || !this.answered ||
      !this.opened.connected()) return
    const now_ms = this.world.clock.elapsed_ms()
    this.removed.clear()
    for (const write of this.waiting.splice(0)) {
      write.until_ms = now_ms
      write.outcome = 'done'
    }
  }

  touch(): void {
    const { clock } = this.world
    clock.cancel(this.idle)
    this.window.show()
    this.idle = clock.after(idle_ms, this.browser.program, () => this.window.hide())
  }

  records(): Map<string, RecordLike> {
    const { store } = this
    if (store === null) return new Map()
    const types = store.scopedTypes.document
    return new Map(store.allRecords().filter(({ typeName }) => types.has(typeName))
      .map((record) => [record.id as string, record as unknown as RecordLike]))
  }

  hash(): string {
    return document_hash([...this.records().values()])
  }

  draw(put: readonly RecordLike[], remove: readonly string[] = []): void {
    const { store } = this
    if (store === null) return
    this.touch()
    this.window.enter(() => (store as StoreInside).atomic(() => {
      if (remove.length > 0) store.remove(remove as TLRecord['id'][])
      if (put.length > 0) store.put(put as unknown as TLRecord[])
    }))
  }

  go(board: string): void {
    this.window.enter(() => {
      this.opened.end()
      this.let_go()
      this.board = board
      this.shown = null
      this.opened = this.open(board)
    })
    this.touch()
  }

  close(told: boolean): void {
    const keeps = told && this.there && this.window.state !== 'stopped' && this.told
    this.window.close(told)
    if (keeps && this.waiting.length > 0) {
      this.kept = [...this.waiting]
      this.kept_new = this.strokes_new()
    }
    this.let_go()
    this.world.clock.cancel(this.idle)
  }

  private strokes_new(): string[] {
    const name = `strokes.${this.screen === 'guest' ? 'guest:' : ''}${this.board}`
    const [, text = ''] = [...this.browser.storage].find(([key]) => key.endsWith(name)) ?? []
    if (text === '') return []
    const { added = [] } = JSON.parse(text) as { added?: readonly { id: string }[] }
    return added.map(({ id }) => id)
  }

  private let_go(): void {
    this.removed.clear()
    for (const write of this.waiting.splice(0)) write.outcome = 'unknown'
  }
}
