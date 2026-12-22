// The send that happens by itself, behind the `auto_send` flag. It adds nothing to the screen:
// it presses the Send that is there, for a take (`talk_take.ts`), for the chat's recording
// (`chat_voice.tsx`) and, where neither runs, for what was only drawn. Listening goes on after,
// so the person talks and draws on, and never thinks of sending.
//
// Nobody can tell a pause from an end for certain, so it does not try to. It asks whether what
// was just said asks for something (tools/auto_send.py). A request goes almost at once; someone
// thinking aloud is given time. A thought carried on after its message went is sent in its turn
// and steers the work already in hand: one run of the agent, not two.

import { Box, type Editor, type TLRecord, type TLShapeId } from 'tldraw'
import { assert } from '../shared/assert'
import type { CropDraft } from '../shared/chat_crop'
import { selection_count_max, type Selection } from '../shared/chat_selection'
import { takes_text } from '../shared/take'
import type { Heard, ScopeEar } from './auto_ear'
import { queue_words_set } from './voice_queue'
import { selection_of, SendError } from './chat_delivery'
import { lane_addressed } from './chat_lanes'
import type { AsideOutcome } from './chat_state'
import { capture_crop } from './crop_capture'
import { stroke_pick } from './stroke_pick'
import { outlines_of } from './talk_shapes'
import type { TalkTake } from './talk_take'

const tick_ms = 100

// How long a voice rests before its words go, in seconds. The recording is one queue: each
// stretch is heard as the speaker rests (tools/auto_send.py) and shown (`voice_queue.ts`), and it
// all goes whole, once, when the model on this computer is sure the speaker has finished. Sure,
// it goes soon; unsure, it keeps listening longer, as Nanda asked on 2026-12-18. Replayed on
// their 101 kept notes: a median end waits 1.4 s, and 2 in 101 go mid-thought.
export const rest = { least: 0.7, most: 2.5 } as const
const recording_quiet_max_ms = 15_000

export function voice_rest({ done }: { done: number | null }): number {
  if (done === null) return rest.most
  return Math.min(rest.most, Math.max(rest.least, rest.most - 3.6 * (done - 0.5)))
}

// How long the microphone stays open after a voice message has gone, for words that follow it,
// in seconds: a guess at the end that the speaker takes back by going on, as Deepgram's Flux and
// Cartesia's turns do. Words in it go as the next message; none, and it closes.
export const linger = { done: 0, voice: 2 } as const
// A microphone gone this long was closed, not only begun again after a message.
const mic_gone_ms = 1500
// While the last recording is put away, one begun again after a message is awaited this long.
const mic_asked_ms = 10_000

// How long a hand rests: twice what it has been resting between these strokes, within bounds.
export const hand = { least: 1.5, most: 4, paper_least: 2.5 } as const

// `gaps` are the rests between the strokes so far, in seconds.
export function hand_rest(gaps: readonly number[], on_something: boolean): number {
  const least = on_something ? hand.least : hand.paper_least
  const longest = Math.max(0, ...gaps)
  return Math.min(hand.most, Math.max(least, longest * 2))
}

// The chat as this needs it, given anew as it changes.
export type ChatLine = {
  readonly free: boolean
  readonly agents: readonly string[]
  readonly lane: string | null
  readonly aside: (
    text: string,
    selection: Selection | undefined,
    begun: (request_id: string) => void,
    crop?: CropDraft,
  ) => Promise<AsideOutcome>
}

// The chat's recorder while it records.
export type ChatMicrophone = {
  // `on`: another recording begins as this one goes.
  readonly send: (picture: CropDraft | undefined, on: boolean) => void
  readonly restart: () => void
  readonly close: () => void
}

const is_ink = (record: TLRecord) =>
  record.typeName === 'shape' && (record.type === 'draw' || record.type === 'highlight')

export type AutoSendHost = {
  readonly ear: ScopeEar
  readonly signal: () => AbortSignal
  elapsed_ms(): number
  every(ms: number, run: () => void): () => void
  on_dispose?: () => void
}

const noop = () => undefined
let words_owner: AutoSend | null = null

export class AutoSend {
  chat: ChatLine | null = null
  microphone: ChatMicrophone | null = null
  readonly ear: ScopeEar
  private readonly host: AutoSendHost
  private readonly ink = new Map<TLShapeId, number>()
  private gaps: { after: TLShapeId; seconds: number }[] = []
  private drew_ms = 0
  private spoke_ms: number
  private sending = false

  // After a message went: how long the microphone waits for more before it closes.
  private lingers: number | null = null
  private sent_ms = 0
  // The takes held at the last look. Takes stopped by hand are held besides them and go by
  // themselves, in turn.
  private held_ids: ReadonlySet<string> | null = null
  private readonly stopped: string[] = []
  private voice_ms = 0
  private talking_ms = 0
  // The recording a message went from while asking for another, and when.
  private asked: { from: ChatMicrophone; ms: number } | null = null
  private stop_timer: () => void = noop
  private active = false
  private disposed = false
  private readonly close: () => void

  // A chat with no canvas beside it, as on Home, has only its microphone to wait for.
  constructor(
    readonly session: string,
    readonly board: { readonly editor: Editor; readonly take: TalkTake } | null,
    host: AutoSendHost,
  ) {
    this.host = host
    this.ear = host.ear
    this.spoke_ms = host.elapsed_ms()
    const unlisten = board?.editor.store.listen(({ changes }) => {
      const drawn = Object.values(changes.added).filter(is_ink)
      const changed = Object.values(changes.updated).filter(([, to]) =>
        this.ink.has(to.id as TLShapeId),
      )
      const now = host.elapsed_ms()
      const last = [...this.ink.keys()].at(-1)
      if (drawn.length && last !== undefined) {
        this.gaps.push({ after: last, seconds: (now - this.drew_ms) / 1000 })
      }
      if (drawn.length || changed.length) this.drew_ms = now
      for (const { id } of drawn) this.ink.set(id as TLShapeId, now)
      const removed = Object.keys(changes.removed)
      for (const id of removed) this.ink.delete(id as TLShapeId)
      if (removed.length) this.gaps = this.gaps.filter(({ after }) => this.ink.has(after))
    }, { source: 'user', scope: 'document' })
    if (board) board.take.sends_itself = true
    this.resume()
    this.close = () => {
      if (this.disposed) return
      this.disposed = true
      this.pause()
      // Closed, what it heard shows on no recording that follows, on this board or another.
      if (words_owner === null || words_owner === this) {
        words_owner = null
        queue_words_set('')
      }
      unlisten?.()
      if (board) board.take.sends_itself = false
      host.on_dispose?.()
    }
  }

  pause(): void {
    this.active = false
    this.stop_timer()
    this.stop_timer = noop
  }

  resume(): void {
    if (this.disposed || this.active || this.host.signal().aborted) return

    this.active = true
    this.stop_timer = this.host.every(tick_ms, () => void this.judge())
  }

  dispose = (): void => this.close()

  // Only what went, and nothing drawn while its message was on its way: that is the next
  // message's, not this one's.
  private forget(ink: readonly TLShapeId[]): void {
    this.ear.forget()
    for (const id of ink) this.ink.delete(id)
    this.gaps = this.gaps.filter(({ after }) => this.ink.has(after))
    this.spoke_ms = this.host.elapsed_ms()
  }

  // What the strokes are about: the shapes they cross or go round.
  private marked(editor: Editor): TLShapeId[] {
    const about = outlines_of(editor, [...this.ink.keys()]).flatMap(
      ({ points }) => stroke_pick(editor, points).ids,
    )
    return [...new Set(about)].map((id) => id as TLShapeId).filter((id) => !this.ink.has(id))
  }

  private hand_rested(editor: Editor, said: boolean, on_something: boolean): boolean {
    if (editor.inputs.getIsDragging() || editor.isIn('draw.drawing')) return false

    const gaps = this.gaps.map((gap) => gap.seconds)
    const needed = said ? hand.least : hand_rest(gaps, on_something)
    return (this.host.elapsed_ms() - this.drew_ms) / 1000 >= needed
  }

  private words_show(heard: Heard | null): void {
    if (heard === null && words_owner !== this) return
    words_owner = heard === null ? null : this
    queue_words_set(heard?.words === '…' ? '' : (heard?.words ?? ''))
  }

  private async judge(): Promise<void> {
    const { board, microphone, chat } = this
    const phase = board?.take.phase.get() ?? 'idle'
    if (board) this.stop_seen(board.take)
    const talking = phase === 'running' || microphone !== null
    if (this.sending || chat === null || phase === 'starting') return

    const now = this.host.elapsed_ms()
    const heard = talking ? this.ear.heard() : null
    this.words_show(heard)
    if (heard?.speaking) this.voice_ms = now

    // Closed by the person meanwhile, it is theirs again: the next time waits for its own message.
    if (this.gone(microphone, talking, now)) this.lingers = null

    // Nothing has followed the last message for as long as it was given: the microphone closes.
    // A voice or a hand at work keeps it, and words not yet sent, whatever the chat is doing.
    const idle = (now - Math.max(this.voice_ms, this.drew_ms, this.sent_ms)) / 1000
    const still = talking && this.ink.size === 0 && !heard?.speaking && !heard?.words
    if (this.lingers !== null && still && idle >= this.lingers) {
      this.lingers = null
      return this.mic_close(board, microphone)
    }

    if (!chat.free) return
    if (board && this.stopped.length > 0) return this.stopped_go(chat, board.take)

    const said = heard !== null && heard.words !== ''
    if (said) this.spoke_ms = now

    if (!said && this.ink.size === 0) {
      // A recording of nothing is begun again, so the words to come do not trail a long quiet.
      const quiet = now - this.spoke_ms > recording_quiet_max_ms
      if (microphone !== null && quiet) {
        this.spoke_ms = now
        microphone.restart()
      }
      return
    }

    if (said && (heard.speaking || heard.quiet < voice_rest(heard))) return

    const inked = this.ink.size ? board : null
    const marked = inked ? this.marked(inked.editor) : []
    if (inked && !this.hand_rested(inked.editor, said, marked.length > 0)) return

    const sig = this.host.signal()
    const sent = [...this.ink.keys()]
    this.sending = true
    const lingers = said ? linger.voice : linger.done
    try {
      const on = lingers > 0
      if (board && phase === 'running') await this.take_go(chat, board, on)
      else if (microphone !== null && said) {
        microphone.send(inked ? await this.picture(inked.editor, sent, marked) : undefined, on)
        this.asked = on ? { from: microphone, ms: this.host.elapsed_ms() } : null
      } else if (inked && !(await this.ink_go(chat, inked.editor, sent, marked))) {
        if (!sig.aborted && this.active) this.drew_ms = this.host.elapsed_ms()
        return
      }
      if (sig.aborted || !this.active) return

      this.forget(sent)
      this.lingers = talking && on ? lingers : null
      this.sent_ms = this.host.elapsed_ms()
    } finally {
      this.sending = false
    }
  }

  // Whether the microphone was closed: away longer than a new recording takes to begin. One asked
  // for is awaited while the last is put away, and what it is given counts from when it hears.
  private gone(microphone: ChatMicrophone | null, talking: boolean, now: number): boolean {
    const { asked } = this
    assert(now >= this.talking_ms, 'time runs on')
    assert(asked === null || now >= asked.ms, 'asked before now')
    if (asked !== null && microphone !== null && microphone !== asked.from) {
      this.asked = null
      this.sent_ms = now
    }
    if (talking) this.talking_ms = now
    const awaited = this.asked !== null && now - this.asked.ms < mic_asked_ms
    return !talking && !awaited && now - this.talking_ms > mic_gone_ms
  }

  // A take held since the last look, and not by us, the person stopped. Every look counts: the
  // lasso stops one and starts another at once (#134), and one may run between two looks (#140).
  private stop_seen(take: TalkTake): void {
    const before = this.held_ids
    if (before === null && take.phase.get() !== 'running') return
    const held = take.held.get().map(({ id }) => id)
    const fresh = held.filter((id) => before?.has(id) === false && !this.stopped.includes(id))
    this.stopped.push(...fresh)
    this.held_ids = new Set(held)
  }

  // Ends the listening the person began, keeping nothing: nothing was said since the last message.
  private mic_close(board: AutoSend['board'], microphone: ChatMicrophone | null): void {
    if (microphone !== null) return microphone.close()

    if (board === null || board.take.phase.get() !== 'running') return

    const before = new Set(board.take.held.get().map((held) => held.id))
    board.take.stop()
    for (const held of board.take.held.get()) {
      if (!before.has(held.id)) board.take.discard(held.id)
    }
  }

  // The take so far goes, and, `on`, another goes on from where it ended.
  private async take_go(
    chat: ChatLine,
    { take, editor }: NonNullable<AutoSend['board']>,
    on: boolean,
  ) {
    take.stop()
    this.held_ids = new Set(take.held.get().map(({ id }) => id))
    const held = take.held.get().at(-1)
    if (on) take.start(editor)

    if (held !== undefined) await this.held_go(chat, take, held.id)
  }

  // Refused, it waits in the chat as a stopped take does, for the Send that is there.
  private async held_go(chat: ChatLine, take: TalkTake, id: string): Promise<void> {
    const text = lane_addressed(takes_text([id]), chat.agents, chat.lane)
    const outcome = await chat.aside(text, undefined, () => undefined)
    if (outcome.kind !== 'refused') take.sent([id])
  }

  // A take the person stopped goes once, with what was drawn while it ran, unless sent already.
  private async stopped_go(chat: ChatLine, take: TalkTake): Promise<void> {
    const id = this.stopped.shift()
    assert(id !== undefined, 'a take was stopped')
    if (!take.held.get().some((held) => held.id === id)) return

    const sig = this.host.signal()
    const sent = [...this.ink.keys()]
    this.sending = true
    try {
      await this.held_go(chat, take, id)
      if (sig.aborted || !this.active) return
      this.forget(sent)
      this.sent_ms = this.host.elapsed_ms()
    } finally {
      this.sending = false
    }
  }

  // Only drawn: the strokes, what they are about, and a picture of them.
  private async ink_go(
    chat: ChatLine,
    editor: Editor,
    ink: readonly TLShapeId[],
    marked: readonly TLShapeId[],
  ): Promise<boolean> {
    const ids = [...ink, ...marked].slice(0, selection_count_max)
    const picture = await this.picture(editor, ink, marked)
    let selection: Selection | undefined
    try {
      selection = selection_of(editor, this.session, ids)
    } catch (error) {
      // More than a message names: the picture carries it.
      if (!(error instanceof SendError) || picture === undefined) throw error
    }
    const text = lane_addressed('', chat.agents, chat.lane)
    const outcome = await chat.aside(text, selection, () => undefined, picture)
    return outcome.kind !== 'refused'
  }

  // The strokes and what they are about, as the person sees them; none where none can be made.
  private async picture(
    editor: Editor,
    ink: readonly TLShapeId[],
    marked: readonly TLShapeId[],
  ): Promise<CropDraft | undefined> {
    const ids = [...ink, ...marked]
    const boxes = ids.flatMap((id) => editor.getShapePageBounds(id) ?? [])
    if (ink.length === 0 || boxes.length === 0) return undefined

    const seen = editor.getViewportScreenBounds()
    const around = Box.Common(boxes).expandBy(32)
    const from = editor.pageToScreen(around.point)
    const to = editor.pageToScreen({ x: around.maxX, y: around.maxY })
    const x = Math.ceil(Math.max(from.x, seen.minX))
    const y = Math.ceil(Math.max(from.y, seen.minY))
    const w = Math.floor(Math.min(to.x, seen.maxX)) - x
    const h = Math.floor(Math.min(to.y, seen.maxY)) - y
    return capture_crop(editor, this.session, new Box(x, y, w, h)).catch(() => undefined)
  }
}
