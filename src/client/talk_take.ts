// Talk while sketching, on the page that does it (`shared/take.ts`). One microphone is held
// for the whole take; a recorder is started afresh for every phrase, so each phrase is a
// recording of its own that can be heard from its first second. A phrase ends at the
// speaker's pause or at its limit, and its sound leaves for the board a second at a time,
// from the moment something is said: quiet before the first word is never sent.
//
// The shapes made or changed on the take's page while a phrase is the one being said are that
// phrase's, and a stroke is its phrase's that it began in. Words said long before the hand
// comes in are not what it draws (`lead_parted`): they are a phrase of their own, keeping only
// a drawing tapped before, and what is drawn begins the next. Paused, nothing is recorded and
// nothing drawn is tied. The take ends on Stop, when the page is left or hidden, when the
// recorder fails, or when the board cannot be reached: what was said until then is kept, and
// waits in the chat to be sent. A few stopped takes wait there together, and another may be
// recorded while they do. The lasso records takes too, and what it circles stands for what is
// drawn (`lasso.ts`).
//
// A drawing tapped while the take runs is given what is said from then on (`aim`): its shapes
// are each phrase's from the phrase's start, as if drawn again, until another drawing or the
// paper is tapped, or something new is drawn. A phrase is not ended sooner for them, nor is a
// take that stops with nothing said since given them as a phrase of its own.
//
// A press shows at once. The microphone is asked for as the press comes down (`prime`), and
// the take is starting from the press until sound is being recorded: its clock stands at
// nothing, what is drawn meanwhile is the first phrase's, and Stop lets it go.

import { atom, computed, type Editor, type Signal, type TLRecord, type TLShape } from 'tldraw'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { voice_bits_per_second } from '../shared/chat_voice'
import {
  lasso_points_max,
  lead_parted,
  phrase_lassos_max,
  phrase_cut,
  phrase_ids_max,
  phrase_spoken,
  take_phrases_max,
  take_seconds_max,
  take_view_valid,
  takes_held_max,
  type DrawnMs,
  type LassoStroke,
  type Phrase,
  type Piece,
  type TakeView,
} from '../shared/take'
import { whiteboard_path } from '../shared/whiteboard'
import { time_real, type Time } from '../shared/time'
import { chat_scope, scope_runtime, type ChatScope, type Stop } from './chat_scope'
import { page_write, reply_unused } from './page_generation'
import type { PickResult, StrokePoint } from './stroke_pick'
import { held_fetch } from './held_fetch'
import { bytes_base64 } from './picture_attach'
import {
  dead_text,
  formats,
  held_release,
  late_text,
  levels_per_second,
  voice_ability,
  VoiceError,
  type Held,
} from './voice_record'

export type TalkPhase = 'idle' | 'starting' | 'running' | 'paused'
export type TalkMode = 'sketch' | 'lasso'

// What was drawn for a phrase, as it is sent: its shapes in order, and when each was drawn.
type Drawn = {
  readonly ids: readonly string[]
  readonly drawn_ms: readonly DrawnMs[]
  readonly lasso?: readonly LassoStroke[]
}

type Mark = PickResult & { readonly points: readonly StrokePoint[] }

// A phrase as this page knows it before the board says more: its number, times and shapes.
export type Said = Pick<Phrase, 'n' | 'start_ms' | 'end_ms'> & Drawn

// What a screen shows of a take while it runs: the page recording it, or a screen watching the
// board's take (`talk_watch.tsx`), which cannot aim it.
export type TakeShown = {
  readonly phase: Signal<TalkPhase>
  readonly mode?: Signal<TalkMode>
  readonly said: Signal<readonly Said[]>
  readonly pending: Signal<readonly string[]>
  readonly clock: Signal<{ readonly seconds: number; readonly level: number }>
  readonly aim?: (ids: readonly string[]) => void
  view_now(): TakeView | null
}

// A stopped take, waiting in the chat to be sent or thrown away.
export type TalkHeld = {
  readonly id: string
  readonly length_ms: number
  readonly said: readonly Said[]
  readonly mode: TalkMode
  readonly board_ready: Promise<boolean>
}

// The shapes made or changed on the take's page since its last phrase, from the press on, and
// when each was first and last touched.
type Gather = {
  readonly lasso: Mark[]
  readonly page: string
  readonly shapes: Map<string, DrawnMs>
  readonly unlisten: () => void
  readonly elapsed_ms: () => number

  // When the hand last drew.
  drew_ms: number
}

type SegmentStage =
  | { phase: 'recording' | 'discarded' | 'sent' }
  | { phase: 'closing' | 'stopped'; close: { readonly end_ms: number } & Drawn }

type Segment = {
  readonly recorder: MediaRecorder
  readonly n: number
  readonly start_ms: number

  // Where in the loudness this recorder began, and when on the elapsed clock.
  readonly from: number
  readonly began_ms: number

  // Where in this recorder's loudness the hand first drew for its phrase, and what the phrase
  // had before then: only what was tapped and carried into it.
  hand_at: number | null
  before: readonly string[]
  slices: Blob[]
  sent: number
  spoken: boolean
  stage: SegmentStage
}

type Run = {
  readonly id: string
  readonly editor: Editor
  readonly mode: TalkMode
  readonly page: string
  stream: MediaStream

  // Whether its microphone is making way for another.
  turning: boolean
  readonly format: string
  readonly levels: readonly number[]

  // Whether the microphone gives nothing, and whether the person has been told.
  readonly dead: () => boolean
  dead_said: boolean
  readonly pause_mic: () => void
  readonly resume_mic: () => void
  readonly release: () => void
  readonly elapsed_ms: () => number
  readonly start_tick: () => Stop
  stop_tick: Stop
  unhook: Stop
  readonly gather: Gather
  readonly shapes: Map<string, DrawnMs>
  board_has: boolean

  // Those of `shapes` that are there only because their drawing was tapped.
  readonly carried: Set<string>
  segment: Segment | null
  // Stop events may arrive out of order after rapid pauses or cuts.
  readonly closing: Segment[]
  spoken_ms: number
  live_since_ms: number | null
  window_start_ms: number
  n: number
  queue: Promise<void>
  queued: number
  readonly board_ready: Promise<boolean>
  board_known: (ready: boolean) => void
  upload:
    | { phase: 'recording' | 'finishing' | 'stopped' | 'failed' }
    | { phase: 'closing'; length_ms: number; tail: Said | null }
}

const tick_ms = 100
const piece_timeout_ms = 10_000
const piece_tries = 4
const queued_max = 64
const view_retry_ms = 1000
const view_timeout_ms = 15_000
const view_absent_max = 5

// How long without a loudness reading before the page takes it that it has no meter, and
// cuts by the clock alone.
const meterless_ms = 2000

// Include both ends. Uniform samples bound the cost of long trails on each recorder piece.
function stroke_of(mark: Mark, ids: readonly string[]): LassoStroke {
  const hits = mark.ids.map((id) => ids.indexOf(id))
  assert(hits.every((index) => index >= 0), 'a stroke can only refer to a shared shape')
  const count = Math.min(mark.points.length, lasso_points_max)
  const step = (mark.points.length - 1) / Math.max(1, count - 1)
  const points = Array.from({ length: count }, (_, i) => {
    const { x, y } = mark.points[Math.round(i * step)]!
    return [Math.round(x * 100) / 100, Math.round(y * 100) / 100] as const
  })
  return { hits, crossed: mark.crossed, points }
}

function drawn_of(shapes: ReadonlyMap<string, DrawnMs>, marks: readonly Mark[] = []): Drawn {
  const ids = [...shapes.keys()].sort().slice(0, phrase_ids_max)
  const drawn_ms = ids.map((id) => shapes.get(id)!)
  if (marks.length === 0) return { ids, drawn_ms }

  return { ids, drawn_ms, lasso: marks.map((mark) => stroke_of(mark, ids)) }
}

const noop: Stop = () => undefined

function rested(time: Time, ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const done = () => {
      time.timeout_clear(handle)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const handle = time.timeout_set(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}

function timed_signal(
  time: Time,
  ms: number,
  gone: AbortSignal | null = null,
): [AbortSignal, Stop] {
  assert(Number.isFinite(ms) && ms > 0, 'a request is given some time')
  const controller = new AbortController()
  if (gone?.aborted) {
    controller.abort()
    return [controller.signal, noop]
  }
  const end = () => {
    time.timeout_clear(handle)
    gone?.removeEventListener('abort', end)
    controller.abort()
  }
  const handle = time.timeout_set(end, ms)
  gone?.addEventListener('abort', end, { once: true })
  const stop = () => {
    time.timeout_clear(handle)
    gone?.removeEventListener('abort', end)
  }
  return [controller.signal, stop]
}

const stroke_open = (record: TLRecord) =>
  record.typeName === 'shape' && record.type === 'draw' && !record.props.isComplete

type Capture =
  | { phase: 'idle' }
  | { phase: 'starting'; gather: Gather }
  | { phase: 'running' | 'paused'; run: Run }

export class TalkTake implements TakeShown {
  readonly ability = voice_ability()
  private readonly capture = atom<Capture>('talk capture', { phase: 'idle' })
  readonly phase = computed<TalkPhase>('talk phase', () => this.capture.get().phase)
  readonly mode = atom<TalkMode>('talk mode', 'sketch')
  readonly clock = atom('talk clock', { seconds: 0, level: 0 })

  // The take being recorded: its phrases so far and the shapes of the one being said.
  readonly now = computed('talk now', () => this.run?.id ?? null)
  readonly said = atom<readonly Said[]>('talk said', [])
  readonly pending = atom<readonly string[]>('talk pending', [])

  // The shapes of the drawing last tapped, given what is said until it is let go.
  private readonly aimed = atom<readonly string[]>('talk aimed', [])

  // The stopped takes waiting to be sent, oldest first, and the board's word on every take
  // this page shows.
  readonly held = atom<readonly TalkHeld[]>('talk held', [])
  readonly views = atom<Readonly<Record<string, TakeView>>>('talk views', {})
  readonly trouble = atom('talk trouble', '')

  private readonly chats = new Map<string, string | null>()
  private shown: string | null = null
  private kept: ReadonlySet<string> | null = null
  private chat_showing = false
  readonly live_chat = atom<string | null>('talk live chat', null)

  // Only this page knows of a take until it is sent or thrown away.
  readonly unsent = () => this.phase.get() !== 'idle' || this.held.get().length > 0

  // A stopped take goes by itself (`auto_send.ts`), so it does not open the chat to wait there.
  sends_itself = false
  // The takes read from the board as their words come, each with the way to give up its read.
  private readonly watching = new Map<string, AbortController>()
  private readonly runs = new Map<string, Run>()
  private readonly discarded = new WeakSet<Run>()
  private bound: ChatScope | null
  private owned: ChatScope | null = null

  constructor(readonly session: string, scope?: ChatScope) {
    this.bound = scope ?? null
  }

  bind_scope(scope: ChatScope | null): void {
    if (this.bound === scope) return
    this.stop()
    for (const id of [...this.watching.keys()]) this.unwatch(id)
    this.owned?.close()
    this.owned = null
    this.bound = scope
    this.watch_shown()
  }

  chat_here(here: string | null, kept: ReadonlySet<string> | null, showing = true): void {
    this.shown = here
    this.kept = kept
    this.chat_showing = showing
    if (here !== null && this.live_chat.get() === null && this.phase.get() !== 'idle') {
      this.live_chat.set(here)
    }
    for (const held of this.held.get()) {
      const chat = this.chats.get(held.id)
      if (chat === undefined) {
        if (here !== null) this.chats.set(held.id, here)
      } else if (chat !== null && kept !== null && !kept.has(chat)) {
        this.chats.set(held.id, null)
      }
    }
    this.watch_shown()
  }

  private watch_shown(): void {
    const shown = new Set(
      this.chat_showing ? this.held_here(this.shown, this.kept).map((held) => held.id) : [],
    )
    if (this.run !== null) shown.add(this.run.id)
    for (const id of [...this.watching.keys()]) {
      if (!shown.has(id)) this.unwatch(id)
    }
    for (const id of shown) {
      if (this.watching.has(id)) continue
      const run = this.runs.get(id) ?? (this.run?.id === id ? this.run : null)
      if (run?.board_has === true) void this.watch(id)
    }
  }

  held_here(here: string | null, kept: ReadonlySet<string> | null): readonly TalkHeld[] {
    return this.held.get().filter((held) => {
      const chat = this.chats.get(held.id)
      if (here === null) return chat === null || chat === undefined || kept?.has(chat) === false
      return chat === here || chat === undefined
    })
  }

  held_chat(id: string): string | null | undefined {
    return this.chats.get(id)
  }

  private scope_now(): ChatScope {
    return this.bound ?? (this.owned ??= chat_scope(this.session))
  }

  private time_now(): Time {
    const scope = this.bound ?? this.owned
    return scope ? scope_runtime(scope).time : time_real
  }

  private get run() {
    const active = this.capture.get()
    return 'run' in active ? active.run : null
  }

  private get opening() {
    const active = this.capture.get()
    return active.phase === 'starting' ? active.gather : null
  }

  private said_ms(run: Run): number {
    const live = run.live_since_ms === null ? 0 : run.elapsed_ms() - run.live_since_ms
    return Math.min(take_seconds_max * 1000, Math.round(run.spoken_ms + live))
  }

  // Whether a press would start a take: none is running, and there is room to hold another.
  startable(): boolean {
    return this.phase.get() === 'idle' && this.held.get().length < takes_held_max
  }

  // The press is coming down on a control that starts a take: the microphone is asked for
  // now. `unprime` when that press is cancelled or leaves the control.
  prime = (): void => {
    if (this.startable() && this.ability === 'ready') this.scope_now().primed.onPointerDown()
  }

  unprime = (): void => {
    if (this.phase.get() === 'idle') (this.bound ?? this.owned)?.primed.onPointerCancel()
  }

  // Begins a take with the press: it is starting at once, and running when the microphone
  // has opened. Takes already waiting in the chat stay there.
  start(editor: Editor, mode: TalkMode = 'sketch'): void {
    if (this.phase.get() !== 'idle') return

    if (!this.startable()) {
      this.trouble.set(`${takes_held_max} takes are waiting in the chat. Send them first.`)
      return
    }

    if (this.ability !== 'ready') {
      this.trouble.set(
        this.ability === 'insecure'
          ? 'Talking needs a secure link. Open this board over https, or on the computer.'
          : 'This browser cannot record.',
      )
      return
    }

    const scope = this.scope_now()
    const rt = scope_runtime(scope)
    if (rt.signal().aborted) return

    const format = formats.find((type) => MediaRecorder.isTypeSupported(type))
    assert(format !== undefined, 'a page that can record has a format')
    const gather = this.gather(editor, mode, rt.elapsed_ms)
    this.mode.set(mode)
    this.live_chat.set(this.shown)
    this.said.set([])
    this.pending.set([])
    this.aimed.set([])
    this.clock.set({ seconds: 0, level: 0 })
    this.trouble.set('')
    this.capture.set({ phase: 'starting', gather })
    rt.take_microphone().then(
      (held) => {
        if (held === null) {
          if (this.opening === gather) this.unopen()
          return
        }
        // Stopped, or the page left, before the microphone opened: it is closed again.
        if (this.opening !== gather) return held_release(held)

        try {
          this.begin(editor, gather, held, format, mode, scope)
        } catch (error) {
          this.stop()
          this.trouble.set(error instanceof VoiceError ? error.message : late_text)
        }
      },
      (error: unknown) => {
        if (!(error instanceof VoiceError)) throw error

        if (this.opening !== gather) return

        this.unopen()
        this.trouble.set(error.message)
      },
    )
  }

  // Folds a take that never began back to nothing.
  private unopen(): void {
    const gather = this.opening
    assert(gather !== null && this.run === null, 'only a take still starting is folded back')
    gather.unlisten()
    this.mode.set('sketch')
    this.pending.set([])
    this.aimed.set([])
    this.capture.set({ phase: 'idle' })
  }

  // Notes the shapes made or changed on the page from the press on, while the take is
  // starting or running: paused, what is drawn is tied to nothing. The lasso's takes gather
  // marks only from completed strokes (`lasso`): it draws nothing.
  private gather(editor: Editor, mode: TalkMode, elapsed_ms: () => number): Gather {
    const page = editor.getCurrentPageId()
    const shapes = new Map<string, DrawnMs>()

    if (mode === 'lasso') {
      return { page, shapes, lasso: [], unlisten: noop, elapsed_ms, drew_ms: 0 }
    }
    const on_page = (record: TLRecord) =>
      record.typeName === 'shape' && editor.getAncestorPageId(record as TLShape) === page
    const gone = (id: string) => editor.store.get(id as TLShape['id']) === undefined
    const unlisten = editor.store.listen(
      ({ changes }) => {
        const phase = this.phase.get()
        const run = this.run?.gather === gather ? this.run : null
        const mine = this.opening === gather || run !== null

        if (!mine || (phase !== 'starting' && phase !== 'running')) return

        // A stroke still under way when its phrase ended goes on being that phrase's.
        const changed = Object.values(changes.updated).filter(
          ([from, to]) => shapes.has(to.id) || !stroke_open(from),
        )
        const touched = [...Object.values(changes.added), ...changed.map(([, to]) => to)]

        // What is drawn while the microphone opens is drawn as the take's clock starts.
        const ms = run === null ? 0 : this.said_ms(run)

        for (const { id } of touched.filter(on_page)) {
          shapes.set(id, [shapes.get(id)?.[0] ?? ms, ms])
          run?.carried.delete(id)
        }

        for (const record of Object.values(changes.removed)) {
          shapes.delete(record.id)
          run?.carried.delete(record.id)
        }

        // Something new drawn takes the words back from the drawing tapped. The phrase being
        // said keeps it, beside what is new.
        if (Object.values(changes.added).some(on_page) || this.aimed.get().some(gone)) {
          this.aimed.set([])
          run?.carried.clear()
        }

        gather.drew_ms = elapsed_ms()
        this.pending.set(drawn_of(shapes).ids)
      },
      { source: 'user', scope: 'document' },
    )
    const gather: Gather = { page, shapes, lasso: [], unlisten, elapsed_ms, drew_ms: 0 }
    return gather
  }

  private begin(
    editor: Editor,
    gather: Gather,
    held: Held,
    format: string,
    mode: TalkMode,
    scope: ChatScope,
  ): void {
    const rt = scope_runtime(scope)
    const live = () => this.phase.get() === 'running'
    let run!: Run
    const heard = rt.mending(held, live, this.stop, {
      able: () => true,
      away: () => this.microphone_away(run),
      back: (stream) => this.microphone_back(run, stream),
      paused: () => this.phase.get() === 'paused',
    })
    try {
      const start_tick = () => rt.every(tick_ms, () => this.tick(editor, run))
      const board = Promise.withResolvers<boolean>()
      run = {
        id: crypto.randomUUID(),
        editor,
        mode,
        page: gather.page,
        stream: held.stream,
        turning: false,
        format,
        levels: heard.levels,
        dead: heard.dead,
        dead_said: false,
        pause_mic: heard.pause,
        resume_mic: heard.resume,
        release: heard.stop,
        elapsed_ms: rt.elapsed_ms,
        start_tick,
        stop_tick: noop,
        unhook: noop,
        gather,
        shapes: gather.shapes,
        board_has: false,
        carried: new Set(),
        segment: null,
        closing: [],
        spoken_ms: 0,
        live_since_ms: rt.elapsed_ms(),
        window_start_ms: 0,
        n: 1,
        queue: Promise.resolve(),
        queued: 0,
        board_ready: board.promise,
        board_known: board.resolve,
        upload: { phase: 'recording' },
      }
      this.capture.set({ phase: 'running', run })
      this.segment_start(run)
      run.stop_tick = start_tick()
      run.unhook = rt.on_end(this.stop)

      document.addEventListener('visibilitychange', this.hidden)
      window.addEventListener('pagehide', this.stop)
    } catch (error) {
      heard.stop()
      throw error
    }
  }

  // A microphone that gives nothing makes way for another: what was being said is a phrase as it
  // stands, and the take goes on with the next.
  private microphone_away(run: Run): void {
    if (run.segment !== null) this.segment_end(run, this.ended_phrase(run, run.segment))

    run.turning = true
    run.spoken_ms = this.said_ms(run)
    run.live_since_ms = null
    this.clock.set({ seconds: run.spoken_ms / 1000, level: 0 })
  }

  private microphone_back(run: Run, stream: MediaStream): void {
    assert(this.run === run, 'a take that has ended opens no microphone')
    assert(this.phase.get() === 'running', 'a paused take opens no microphone')
    const before = run.stream
    run.stream = stream
    try {
      this.segment_start(run)
    } catch (error) {
      run.stream = before
      throw error
    }
    run.turning = false
    run.live_since_ms = run.elapsed_ms()
  }

  private segment_start(run: Run): void {
    assert(run.segment === null, 'one recorder runs at a time')
    if (run.n > take_phrases_max) return this.stop()

    assert(run.n <= take_phrases_max, 'a phrase stays within the take limit')
    const options = { mimeType: run.format, audioBitsPerSecond: voice_bits_per_second }
    const segment: Segment = {
      recorder: new MediaRecorder(run.stream, options),
      n: run.n,
      start_ms: run.window_start_ms,
      from: run.levels.length,
      began_ms: run.elapsed_ms(),
      hand_at: null,
      before: [],
      slices: [],
      sent: 0,
      spoken: false,
      stage: { phase: 'recording' },
    }
    segment.recorder.ondataavailable = (event) => {
      if (segment.stage.phase === 'discarded' || segment.stage.phase === 'sent') return
      if (event.data.size > 0) segment.slices.push(event.data)

      this.flush(run, segment)
    }
    segment.recorder.onstop = () => {
      if (segment.stage.phase !== 'closing') return
      segment.stage.phase = 'stopped'
      this.flush(run, segment)
    }
    segment.recorder.onerror = () => {
      if (this.run === run) this.stop()
    }
    segment.recorder.start(1000)
    run.segment = segment
    this.carry(run)
  }

  // The drawing tapped is the coming phrase's too, from its start.
  private carry(run: Run): void {
    const ms = this.said_ms(run)

    for (const id of this.aimed.get()) {
      if (run.shapes.has(id)) continue

      run.shapes.set(id, [ms, ms])
      run.carried.add(id)
    }

    this.pending.set(drawn_of(run.shapes).ids)
  }

  // Keep the lasso strokes separately from the set used to highlight shapes. A tap on
  // paper clears both for the current phrase. A loop on paper has a path and no hits.
  lasso(mark: Mark | null): boolean {
    const run = this.run
    const gather = run?.gather ?? this.opening
    if (!gather || this.mode.get() !== 'lasso' || this.phase.get() === 'paused') return true

    const { lasso, shapes } = gather
    if (mark === null) {
      shapes.clear()
      lasso.length = 0
    } else {
      const added = mark.ids.filter((id) => !shapes.has(id))
      if (lasso.length >= phrase_lassos_max || shapes.size + added.length > phrase_ids_max) {
        return false
      }

      const ms = run === null ? 0 : this.said_ms(run)
      for (const id of mark.ids) shapes.set(id, [shapes.get(id)?.[0] ?? ms, ms])
      lasso.push(mark)
      gather.drew_ms = gather.elapsed_ms()
    }
    this.pending.set(drawn_of(shapes).ids)
    return true
  }

  // A drawing tapped while the take runs: what is said from now on is its, and the phrase being
  // said lets go of the one tapped before. None lets go. Also records an aim made while the
  // microphone is still opening, so the first phrase starts with it.
  aim = (ids: readonly string[]): void => {
    const capped = ids.slice(0, phrase_ids_max)
    const run = this.run

    if (run === null) {
      if (this.opening !== null) {
        this.aimed.set(capped)
        this.pending.set(capped)
      }

      return
    }

    for (const id of run.carried) run.shapes.delete(id)

    run.carried.clear()
    this.aimed.set(capped)

    if (this.phase.get() === 'running') return this.carry(run)

    this.pending.set(drawn_of(run.shapes).ids)
  }

  // The loudness this recorder has heard. A page with no meter is taken to hear speech
  // throughout, so its phrases are cut at their limit.
  private heard(run: Run, segment: Segment): readonly number[] {
    const age_ms = run.elapsed_ms() - segment.began_ms

    if (run.levels.length > 0 || age_ms < meterless_ms) return run.levels.slice(segment.from)

    return Array<number>(Math.floor((age_ms / 1000) * levels_per_second)).fill(1)
  }

  private tick(editor: Editor, run: Run): void {
    const segment = run.segment

    const dead = run.dead()

    if (dead && !run.dead_said) this.trouble.set(dead_text)
    if (!dead && run.dead_said && this.trouble.get() === dead_text) this.trouble.set('')
    run.dead_said = dead

    if (segment === null) return

    const ms = this.said_ms(run)
    this.clock.set({ seconds: ms / 1000, level: run.levels.at(-1) ?? 0 })
    const full = ms >= take_seconds_max * 1000 || run.n > take_phrases_max

    const failed = run.upload.phase === 'failed'
    if (full || failed || editor.getCurrentPageId() !== run.page) return this.stop()

    const levels = this.heard(run, segment)
    const rested_s = (run.elapsed_ms() - run.gather.drew_ms) / 1000
    // A lasso points at existing ink. It never splits earlier words from their targets.
    const mark = run.gather.lasso.length ? 'path'
      : run.mode === 'sketch' && run.shapes.size > run.carried.size ? 'drawn'
      : run.carried.size ? 'target' : 'clear'
    const drawn = mark === 'drawn' ? rested_s : null

    if (drawn === null) segment.before = [...run.shapes.keys()]
    else segment.hand_at ??= levels.length

    if (segment.hand_at !== null && lead_parted(levels, levels_per_second, segment.hand_at)) {
      this.segment_end(run, true, segment.before)
      return this.segment_start(run)
    }

    const active_stroke = editor.isIn('draw.drawing') || editor.isIn('lasso.stroking')
    const hand_rest = mark === 'path' ? rested_s : drawn
    const cut = phrase_cut(levels, levels_per_second, active_stroke ? 0 : hand_rest)

    if (cut === 'go') {
      // The first word sends what the recorder holds, without waiting for its next second.
      const spoken = phrase_spoken(levels, levels_per_second)

      if (!segment.spoken && spoken) this.flush(run, segment)

      return
    }

    this.segment_end(run, cut !== 'quiet')
    this.segment_start(run)
  }

  // Ends the recorder in hand. What it heard is a phrase, or was only quiet and is let go.
  // Parted from what the hand has begun, the phrase keeps only `before` of what is drawn, and
  // the rest goes on to the next.
  private segment_end(run: Run, phrase: boolean, before: readonly string[] | null = null): void {
    const segment = run.segment
    assert(segment !== null, 'a recorder is in hand')
    run.segment = null

    if (phrase) {
      const end_ms = Math.max(this.said_ms(run), segment.start_ms)
      const { n, start_ms } = segment
      const kept = [...run.shapes].filter(([id]) => before === null || before.includes(id))
      const close = { end_ms, ...drawn_of(new Map(kept), run.gather.lasso) }
      segment.stage = { phase: 'closing', close }
      segment.spoken = true
      this.said.set([...this.said.get(), { n, start_ms, ...close }])

      for (const [id] of kept) run.shapes.delete(id)

      run.carried.clear()

      run.gather.lasso.length = 0

      this.pending.set(drawn_of(run.shapes).ids)
      run.window_start_ms = end_ms
      run.n += 1
      if (run.closing.length >= queued_max) {
        this.overloaded(run)
        segment.stage = { phase: 'discarded' }
      } else {
        run.closing.push(segment)
      }
    } else {
      segment.stage = { phase: 'discarded' }
    }

    if (segment.recorder.state !== 'inactive') return segment.recorder.stop()

    // A recorder that has already ended will say nothing more: what it gave is all of it.
    if (segment.stage.phase === 'closing') segment.stage.phase = 'stopped'
    this.flush(run, segment)
  }

  // Sends what a recorder holds, once something has been said: each second as its own piece,
  // and the last of a closed phrase marked so. A phrase's pieces all go before the next's.
  private flush(run: Run, source: Segment): void {
    // Only the oldest recorder may advance. A younger one may already
    // have delivered both its last blob and stop before the oldest did.
    if (source !== (run.closing[0] ?? run.segment)) return
    for (;;) {
      const segment = run.closing[0] ?? run.segment
      if (!segment) break
      segment.spoken ||= phrase_spoken(this.heard(run, segment), levels_per_second)
      if (!segment.spoken) return

      const ending = segment.stage.phase === 'stopped'
      const slices = segment.slices
      segment.slices = []
      slices.forEach((slice, index) => {
        this.send(run, segment, slice, ending && index === slices.length - 1)
      })
      if (!ending) return
      if (slices.length === 0) this.send(run, segment, null, true)

      assert(run.closing[0] === segment, 'the oldest recording finishes first')
      segment.stage = { phase: 'sent' }
      run.closing.shift()
    }
    this.finish(run)
  }

  private send(run: Run, segment: Segment, slice: Blob | null, closed: boolean): void {
    const fields = {
      take: run.id,
      page: run.page,
      phrase: segment.n,
      piece: segment.sent,
      start_ms: segment.start_ms,
      ...('close' in segment.stage ? segment.stage.close : {
        end_ms: Math.max(this.said_ms(run), segment.start_ms),
        ...drawn_of(run.shapes, run.gather.lasso),
      }),
      closed,
    }
    segment.sent += 1
    this.enqueue(run, async () => {
      const bytes = slice === null ? null : new Uint8Array(await slice.arrayBuffer())
      return { ...fields, audio: bytes === null ? '' : bytes_base64(bytes) }
    })
  }

  private overloaded(run: Run): void {
    run.board_known(false)
    run.upload = { phase: 'failed' }
    this.trouble.set('The computer is not keeping up. The take ended with what it has.')
  }

  // One piece at a time, in order. A piece the board refuses, or cannot be given after a few
  // tries, ends the take with what the board has.
  private enqueue(run: Run, build: () => Promise<Piece | { take: string; length_ms: number }>) {
    if (run.upload.phase === 'failed' || this.discarded.has(run)) return

    if (run.queued >= queued_max) return this.overloaded(run)

    run.queued += 1
    run.queue = run.queue.then(async () => {
      const body = run.upload.phase === 'failed' ? null : await build()
      const refusal = body === null ? null : await take_post(this.session, body, this.time_now())
      run.queued -= 1

      if (run.upload.phase === 'failed') return
      if (refusal === null) {
        run.board_has = true
        this.watch_shown()
        if (body && 'length_ms' in body) {
          run.board_known(true)
          run.upload = { phase: 'stopped' }
        }
        return
      }

      run.board_known(false)
      run.upload = { phase: 'failed' }
      this.trouble.set(refusal)
    })
  }

  // A recorder ended by hand heard a phrase if its sound has begun to go to the board, or
  // if something was said.
  private ended_phrase(run: Run, segment: Segment): boolean {
    return segment.sent > 0 || phrase_spoken(this.heard(run, segment), levels_per_second)
  }

  pause = (): void => {
    const run = this.run

    if (run === null || this.phase.get() !== 'running') return

    // What was being said is a phrase as it stands: nothing is recorded while paused.
    if (run.segment !== null) this.segment_end(run, this.ended_phrase(run, run.segment))
    run.spoken_ms = this.said_ms(run)
    run.live_since_ms = null
    run.stop_tick()
    run.stop_tick = noop
    run.pause_mic()
    this.capture.set({ phase: 'paused', run })
    this.clock.set({ seconds: run.spoken_ms / 1000, level: 0 })
  }

  resume = (): void => {
    const run = this.run

    if (run === null || this.phase.get() !== 'paused') return

    this.capture.set({ phase: 'running', run })
    run.stop_tick = run.start_tick()
    run.resume_mic()

    if (run.turning) return

    run.live_since_ms = run.elapsed_ms()
    this.segment_start(run)
  }

  private hidden = (): void => {
    if (document.visibilityState === 'hidden') this.stop()
  }

  // Ends the take, keeping what was said. Shapes drawn since the last phrase with nothing
  // said are a phrase of their own, without words.
  stop = (): void => {
    const run = this.run

    if (this.opening !== null) return this.unopen()

    if (run === null) return

    this.capture.set({ phase: 'idle' })
    run.stop_tick()
    run.stop_tick = noop
    run.unhook()
    run.unhook = noop
    run.gather.unlisten()
    document.removeEventListener('visibilitychange', this.hidden)
    window.removeEventListener('pagehide', this.stop)

    if (run.segment !== null) {
      this.segment_end(run, this.ended_phrase(run, run.segment))
    }

    for (const id of run.carried) run.shapes.delete(id)

    const length_ms = this.said_ms(run)
    run.spoken_ms = length_ms
    run.live_since_ms = null
    const start_ms = run.window_start_ms
    const drawn = drawn_of(run.shapes, run.gather.lasso)
    // A take that has said its last allowed phrase ends with what it holds: drawings begun
    // after the limit have no phrase slot left.
    const tail =
      run.n <= take_phrases_max && (drawn.ids.length || drawn.lasso)
        ? { n: run.n, start_ms, end_ms: length_ms, ...drawn }
        : null
    assert(length_ms >= start_ms, 'a take is as long as its phrases')

    const said = tail === null ? this.said.get() : [...this.said.get(), tail]
    run.release()
    this.mode.set('sketch')
    this.said.set([])
    this.pending.set([])
    this.aimed.set([])
    this.clock.set({ seconds: length_ms / 1000, level: 0 })

    if (said.length === 0) return this.forget([run.id])

    assert(this.held.get().length < takes_held_max, 'a take starts only with room to hold it')
    if (run.upload.phase !== 'failed') {
      run.upload = { phase: 'closing', length_ms, tail }
      this.finish(run)
    }
    this.runs.set(run.id, run)
    const chat = this.live_chat.get()
    if (chat !== null) this.chats.set(run.id, chat)
    this.held.set([
      ...this.held.get(),
      { id: run.id, length_ms, said, mode: run.mode, board_ready: run.board_ready },
    ])
    this.watch_shown()
  }

  // Tells the board the take has ended, after the last words have gone: a phrase whose final
  // second is still coming out of its recorder goes first.
  private finish(run: Run): void {
    if (run.upload.phase !== 'closing' || run.closing.length !== 0) return
    const { tail, length_ms } = run.upload
    run.upload = { phase: 'finishing' }
    const piece = { take: run.id, page: run.page, piece: 0, closed: true, audio: '' }

    if (tail !== null) {
      const { n, ...drawn } = tail
      this.enqueue(run, async () => ({ ...piece, phrase: n, ...drawn }))
    }

    this.enqueue(run, async () => ({ take: run.id, length_ms }))
  }

  // Throws one held take away: the board lets go of it and of any sound still waiting.
  discard = (id: string): void => {
    if (!this.held.get().some((held) => held.id === id)) return

    const run = this.runs.get(id)
    if (run !== undefined) {
      this.discarded.add(run)
      run.board_known(false)
      run.upload = { phase: 'failed' }
    }
    this.forget([id])
    void take_post(this.session, { take: id, discard: true }, this.time_now())
  }

  // Held takes have gone to the agent: the board keeps them, and this page lets them go.
  sent = (ids: readonly string[]): void => this.forget(ids)

  private forget(ids: readonly string[]): void {
    for (const id of ids) {
      this.unwatch(id)
      this.runs.delete(id)
      this.chats.delete(id)
    }

    this.held.set(this.held.get().filter((held) => !ids.includes(held.id)))
    this.views.set(
      Object.fromEntries(Object.entries(this.views.get()).filter(([id]) => !ids.includes(id))),
    )
  }

  // The take being recorded, as the board has it so far.
  view_now(): TakeView | null {
    const id = this.now.get()
    return id === null ? null : (this.views.get()[id] ?? null)
  }

  dispose(): void {
    this.stop()
    this.bound?.primed.onPointerCancel()
    for (const id of [...this.watching.keys()]) this.unwatch(id)
    this.owned?.close()
    this.owned = null
  }

  // Reads a take from the board as its words come, for as long as this page shows it: the
  // one being recorded, and each one held.
  private async watch(id: string): Promise<void> {
    const gone = new AbortController()
    this.watching.set(id, gone)
    let rev = -1
    let absent = view_absent_max

    while (this.watching.get(id) === gone) {
      const read = await take_read(this.session, id, rev, gone.signal, this.time_now())

      if (this.watching.get(id) !== gone) return

      if (read.view === null) {
        if (read.gone) {
          absent -= 1
          if (rev !== -1 || absent === 0) {
            const run = this.runs.get(id) ?? (this.run?.id === id ? this.run : null)
            if (run !== null) run.board_has = false
            this.unwatch(id)
            return
          }
        }
        await rested(this.time_now(), view_retry_ms, gone.signal)
        continue
      }

      rev = read.view.rev
      this.views.set({ ...this.views.get(), [id]: read.view })
    }
  }

  // No longer read: the read the board is holding is given up with it.
  private unwatch(id: string): void {
    this.watching.get(id)?.abort()
    this.watching.delete(id)
  }
}

// Gives the board one piece, or the word to stop. Null once the board has it; otherwise why
// the take cannot go on.
async function take_post(session: string, body: object, time: Time): Promise<string | null> {
  const action = 'audio' in body ? 'take/piece' : 'take/stop'
  const url = `${whiteboard_path}${action}?${board_query(session)}`

  for (let tries = 0; tries < piece_tries; tries += 1) {
    const [signal, stop_wait] = timed_signal(time, piece_timeout_ms)
    try {
      const response = await page_write(url, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
        cache: 'no-store',
        signal,
      })

      if (!response.ok && response.status < 500) {
        const refusal = (await response.json()) as { message?: unknown }
        return `${String(refusal.message ?? 'The board refused the take.')} What was said is kept.`
      }
      reply_unused(response)
      if (response.ok) return null
    } catch (error) {
      if (!(error instanceof Error)) throw error
    } finally {
      stop_wait()
    }

    await rested(time, view_retry_ms)
  }

  return 'Lost the computer. The take ended with what it had heard.'
}

// The take as the board has it, held by the board until it differs from `rev`. Null when
// the board cannot be asked or does not have the take yet.
export async function take_view(
  session: string,
  id: string,
  rev: number,
  gone: AbortSignal | null = null,
  time: Time = time_real,
): Promise<TakeView | null> {
  return (await take_read(session, id, rev, gone, time)).view
}

type TakeRead = { view: TakeView | null; gone: boolean }

async function take_read(
  session: string,
  id: string,
  rev: number,
  gone: AbortSignal | null = null,
  time: Time = time_real,
): Promise<TakeRead> {
  const query = `${board_query(session)}&take=${id}&rev=${rev}&wait=1`
  const [signal, stop_wait] = timed_signal(time, view_timeout_ms, gone)

  try {
    const response = await held_fetch(`${whiteboard_path}take/view?${query}`, {
      cache: 'no-store',
      signal,
    })
    if (!response.ok) return { view: null, gone: response.status === 404 }
    const view: unknown = await response.json()
    const kept = take_view_valid(view, session) && view.id === id ? view : null
    return { view: kept, gone: false }
  } catch (error) {
    if (!(error instanceof Error)) throw error

    return { view: null, gone: false }
  } finally {
    stop_wait()
  }
}

// A take as it is shown: each phrase said, with what the board knows of it.
export function talk_phrases(said: readonly Said[], view: TakeView | null): Phrase[] {
  const known = view?.phrases ?? []
  assert(said.every((phrase, index) => phrase.n === index + 1), 'phrases are numbered in order')
  const shown = said.map((phrase): Phrase => known[phrase.n - 1] ?? { ...phrase, state: 'closed' })
  return shown.length >= known.length ? shown : [...known]
}
