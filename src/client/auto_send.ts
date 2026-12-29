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
import type { TalkHeld, TalkPhase, TalkTake } from './talk_take'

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
// A recording put away for a take shows in its chat within this long, or is no longer there.
const kept_shown_ms = 1000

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

  // Sends the recording that waits in the chat, with all its field holds; null with none there.
  readonly voice: ((picture: CropDraft | undefined) => void) | null
  readonly chat_id?: string | null
  readonly voice_key?: string
}

const chat_of = (chat: ChatLine): string | null => chat.chat_id ?? null

const chat_same = (bound: string | null, chat: ChatLine | null): boolean =>
  chat !== null && (chat.chat_id ?? null) === bound

type InkChat = string | null

const ink_of = (chat: ChatLine | null): InkChat => (chat === null ? null : chat_of(chat))

const ink_chat_same = (mark: InkChat, chat: ChatLine | null): boolean =>
  mark === null || mark === ink_of(chat)

// The chat's recorder while it records.
export type ChatMicrophone = {
  // `on`: another recording begins as this one goes.
  readonly send: (picture: CropDraft | undefined, on: boolean) => void
  readonly restart: () => void
  readonly close: () => void

  // Ends the recording and leaves it with its chat, to be sent. Says whether it is there, by
  // the sound of the recording.
  readonly keep: () => Promise<boolean | string>
}

type Linger = {
  readonly seconds: number
  readonly chat_id: string | null
}

// A chat's recording put away as a take began, with what was drawn for it: it goes before the
// take. `kept_ms` is when its chat had it.
type Owed = {
  readonly ink: readonly TLShapeId[]
  readonly chat_id: string | null
  readonly lane: string | null
  voice_key: string | undefined
  kept_ms: number | null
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

// Said, though its words may still be on their way from the models.
const voiced = (heard: Heard) => heard.speaking || heard.words !== ''

// A page out of sight sends nothing, as the chat's reader and the take already do.
const page_hidden = (): boolean => typeof document !== 'undefined' && document.hidden

const noop = () => undefined
let words_owner: AutoSend | null = null
const sending_takes = new WeakMap<TalkTake, Set<string>>()
const held_bindings = new WeakMap<TalkTake, Map<string, string | null>>()

export class AutoSend {
  chat: ChatLine | null = null
  microphone: ChatMicrophone | null = null
  readonly ear: ScopeEar
  private readonly host: AutoSendHost
  private readonly ink = new Map<TLShapeId, InkChat>()
  private gaps: { after: TLShapeId; seconds: number }[] = []
  private drew_ms = 0
  private spoke_ms: number
  private sending = false

  // After a message went: how long the microphone waits for more before it closes.
  private lingers: Linger | null = null
  private sent_ms = 0
  // The takes held at the last look. Takes stopped by hand are held besides them and go by
  // themselves, in turn.
  private held_ids: ReadonlySet<string> = new Set<string>()
  private readonly stopped: string[] = []
  private take_chats = new Map<string, string | null>()
  private running: string | null | undefined
  private voice_ms = 0
  private talking_ms = 0
  // The recording a message went from while asking for another, and when.
  private asked: { from: ChatMicrophone; ms: number } | null = null
  // Whether the chat's recording holds words not yet sent, and what recorded at the last look.
  private spoke = false
  private recorded = { chat: false, take: false }
  private take_ms = 0
  private owed: Owed | null = null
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
    if (board && typeof board.take.held_chat !== 'function') {
      this.held_ids = new Set(board.take.held?.get().map(({ id }) => id) ?? [])
    }
    if (board && typeof board.take.held_chat === 'function') {
      this.take_chats = held_bindings.get(board.take) ?? new Map()
      held_bindings.set(board.take, this.take_chats)
    }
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
      for (const { id } of drawn) this.ink.set(id as TLShapeId, ink_of(this.chat))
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
  private forget(ink: readonly TLShapeId[], spoken = false): void {
    if (spoken) {
      this.ear.forget()
      this.spoke = false
    }
    this.ink_forget(ink)
    this.spoke_ms = this.host.elapsed_ms()
  }

  private ink_forget(ink: readonly TLShapeId[]): void {
    for (const id of ink) this.ink.delete(id)
    this.gaps = this.gaps.filter(({ after }) => this.ink.has(after))
  }

  // What the strokes are about: the shapes they cross or go round.
  private marked(editor: Editor, ink = [...this.ink.keys()]): TLShapeId[] {
    const about = outlines_of(editor, ink).flatMap(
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

  private ink_for(chat: ChatLine | null): TLShapeId[] {
    return [...this.ink]
      .filter(([, mark]) => ink_chat_same(mark, chat))
      .map(([id]) => id)
  }

  private nothing_said(
    said: boolean,
    microphone: ChatMicrophone | null,
    now: number,
    queued: number,
  ): boolean {
    if (said || queued > 0) return false
    // A recording of nothing is begun again, so the words to come do not trail a long quiet.
    const quiet = now - this.spoke_ms > recording_quiet_max_ms
    if (microphone !== null && quiet) {
      this.spoke_ms = now
      microphone.restart()
    }
    return true
  }

  private async judge(): Promise<void> {
    const { board, microphone, chat } = this
    const phase = board?.take.phase.get() ?? 'idle'
    if (board) {
      this.stop_seen(board.take, phase, chat)
      this.one_recording(board.take, microphone, chat)
    }
    if (this.lingers !== null && !chat_same(this.lingers.chat_id, chat)) this.lingers = null
    const talking = phase === 'running' || microphone !== null
    if (this.sending || chat === null || phase === 'starting' || page_hidden()) return

    const now = this.host.elapsed_ms()
    const own = this.ink_for(chat)
    const heard = talking ? this.ear.heard() : null
    this.words_show(heard)
    if (heard?.speaking) this.voice_ms = now
    this.spoke_note(heard, phase === 'running')

    // Closed by the person meanwhile, it is theirs again: the next time waits for its own message.
    if (this.gone(microphone, talking, now)) this.lingers = null

    if (talking && this.lingered(heard, now, own.length)) {
      this.lingers = null
      return this.mic_close(board, microphone, chat)
    }

    if (!chat.free) return
    if (board && this.owed !== null) return this.owed_go(chat, board.editor, this.owed)
    if (board !== null && (await this.stopped_go(chat, board.take))) return
    if (board !== null && phase === 'running' && !this.take_here(chat)) return

    const said = heard !== null && heard.words !== ''
    if (said) this.spoke_ms = now

    if (this.nothing_said(said, microphone, now, own.length)) return

    if (said && (heard.speaking || heard.quiet < voice_rest(heard))) return

    const inked = own.length > 0 ? board : null
    const marked = inked ? this.marked(inked.editor, own) : []
    if (inked && !this.hand_rested(inked.editor, said, marked.length > 0)) return

    const sig = this.host.signal()
    const sent = board !== null && phase === 'running' ? [...this.ink.keys()] : own
    this.sending = true
    const lingers = said ? linger.voice : linger.done
    try {
      const on = lingers > 0
      if (board && phase === 'running') await this.take_go(chat, board, on)
      else if (microphone !== null && said) {
        const picture = inked ? await this.picture(inked.editor, sent, marked) : undefined
        if (!this.mic_send(chat, microphone, picture, on, sig)) return
      } else if (inked && !(await this.ink_go(chat, inked.editor, sent, marked))) {
        if (!sig.aborted && this.active && !page_hidden()) this.drew_ms = this.host.elapsed_ms()
        return
      }
      if (sig.aborted || !this.active) return

      this.forget(sent, microphone !== null && said && !(board && phase === 'running'))
      this.lingers = talking && on ? { seconds: lingers, chat_id: chat.chat_id ?? null } : null
      this.sent_ms = this.host.elapsed_ms()
    } finally {
      this.sending = false
    }
  }

  private mic_send(
    chat: ChatLine,
    microphone: ChatMicrophone,
    picture: CropDraft | undefined,
    on: boolean,
    sig: AbortSignal,
  ): boolean {
    const current = this.chat
    const same =
      current !== null &&
      (current.chat_id ?? null) === (chat.chat_id ?? null) &&
      current.lane === chat.lane
    if (!same || this.microphone !== microphone || sig.aborted || !this.active) return false
    if (page_hidden()) return false
    microphone.send(picture, on)
    this.asked = on ? { from: microphone, ms: this.host.elapsed_ms() } : null
    return true
  }

  // While a take runs, what is heard is the take's.
  private spoke_note(heard: Heard | null, taking: boolean): void {
    if (this.microphone === null) this.spoke = false
    else if (!taking) this.spoke ||= heard !== null && voiced(heard)
  }

  // Nothing has followed the last message for as long as it was given: the microphone closes.
  // A voice or a hand at work keeps it, and words not yet sent, whatever the chat is doing.
  private lingered(heard: Heard | null, now: number, queued: number): boolean {
    const linger = this.lingers
    if (linger === null) return false
    const idle = (now - Math.max(this.voice_ms, this.drew_ms, this.sent_ms)) / 1000
    const still = queued === 0 && (heard === null || !voiced(heard))
    return still && idle >= linger.seconds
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

  // The chat's recorder and a take do not record together: only one is heard, and what the other
  // held was thrown away. The one begun last goes on. A chat's recording gives way with its words
  // kept, and they go first; a take gives way stopped, and goes by itself as any does. One of the
  // chat's that opens late, or that we asked for after a message, is not the person's last press.
  private one_recording(
    take: TalkTake,
    microphone: ChatMicrophone | null,
    chat: ChatLine | null,
  ): void {
    const was = this.recorded
    const now = this.host.elapsed_ms()
    const phase = take.phase.get()
    const both = { chat: microphone !== null, take: phase === 'starting' || phase === 'running' }
    this.recorded = both
    if (both.take && !was.take) this.take_ms = now
    if (microphone === null || !both.take || (was.chat && was.take)) return

    this.lingers = null
    const pressed_last = was.take && this.asked === null && now - this.take_ms >= mic_gone_ms
    if (pressed_last) return this.stop_held(take, chat)

    this.asked = null
    if (!this.spoke) {
      const heard = was.chat ? this.ear.heard() : null
      if (heard === null || !voiced(heard)) return microphone.close()
    }

    this.spoke = false
    const owed: Owed = {
      ink: this.ink_for(chat),
      chat_id: chat?.chat_id ?? null,
      lane: chat?.lane ?? null,
      voice_key: undefined,
      kept_ms: null,
    }
    this.owed = owed
    void microphone.keep().then((kept) => {
      if (this.owed !== owed) return
      if (!kept) {
        this.owed = null
        return
      }
      if (typeof kept === 'string') owed.voice_key = kept
      owed.kept_ms = this.host.elapsed_ms()
    }, (error: unknown) => {
      this.owed = null
      throw error
    })
  }

  // The recording put away for a take goes, before the take does. Sent, taken away or turned
  // from by the person meanwhile, it is theirs, and waits with its chat if it is still there.
  private async owed_go(chat: ChatLine, editor: Editor, owed: Owed): Promise<void> {
    if (owed.kept_ms === null) return
    const same_chat = (chat.chat_id ?? null) === owed.chat_id && chat.lane === owed.lane
    if (!same_chat) {
      this.owed = null
      return
    }
    const voice = chat.voice
    const wrong =
      voice !== null && owed.voice_key !== undefined && chat.voice_key !== owed.voice_key
    if (voice === null || wrong) {
      if (this.host.elapsed_ms() - owed.kept_ms > kept_shown_ms) this.owed = null
      return
    }

    const key = owed.voice_key ?? chat.voice_key
    const ink = owed.ink.filter((id) => this.ink.has(id))
    const sig = this.host.signal()
    this.owed = null
    this.sending = true
    try {
      const picture = await this.picture(editor, ink, this.marked(editor, ink))
      if (sig.aborted || !this.active) return
      if (page_hidden()) {
        this.owed ??= owed
        return
      }
      const current = this.chat
      if (current === null || current.voice === null) return
      if ((current.chat_id ?? null) !== owed.chat_id || current.lane !== owed.lane) return
      const same_voice =
        key === undefined
          ? current.voice_key === undefined && current.voice === voice
          : current.voice_key === key
      if (!same_voice) return
      current.voice(picture)
      this.ink_forget(ink)
    } finally {
      this.sending = false
    }
  }

  private bind_take(take: TalkTake, id: string, fallback: string | null | undefined): void {
    const to = typeof take.held_chat === 'function' ? take.held_chat(id) : undefined
    if (typeof to === 'string') this.take_chats.set(id, to)
    else if (to === undefined && !this.take_chats.has(id) && fallback !== undefined) {
      this.take_chats.set(id, fallback)
    }
  }

  private stop_held(take: TalkTake, chat: ChatLine | null): void {
    const before = new Set(take.held?.get().map(({ id }) => id) ?? [])
    take.stop()
    const latest = take.held?.get().at(-1)
    if (latest === undefined || before.has(latest.id)) return
    const own =
      this.running !== undefined ? this.running : chat === null ? undefined : chat_of(chat)
    this.bind_take(take, latest.id, own)
  }

  // A take held since the last look, and not by us, the person stopped. Every look counts: the
  // lasso stops one and starts another at once (#134), and one may run between two looks (#140).
  private stop_seen(take: TalkTake, phase: TalkPhase, chat: ChatLine | null): void {
    if (chat !== null) this.chat_moved(take, chat)
    const before = this.held_ids
    const held = take.held?.get().map(({ id }) => id) ?? []
    const fresh = held.filter((id) => !before.has(id) && !this.stopped.includes(id))
    const own = this.chat_to_send(chat)
    for (const id of fresh) this.bind_take(take, id, own)
    if (fresh.length > 0) this.running = undefined
    this.stopped.push(...fresh)
    if (typeof take.held_chat === 'function') {
      if (chat !== null && chat_of(chat) === null) {
        for (const id of this.stopped) this.bind_take(take, id, null)
      }
    } else if (own !== undefined) {
      for (const id of this.stopped) if (!this.take_chats.has(id)) this.take_chats.set(id, own)
    }
    this.held_ids = new Set(held)
    const live = new Set(held)
    for (const id of this.take_chats.keys()) if (!live.has(id)) this.take_chats.delete(id)
    for (let at = this.stopped.length - 1; at >= 0; at -= 1) {
      if (!live.has(this.stopped[at]!)) this.stopped.splice(at, 1)
    }
    if (phase === 'idle') this.running = undefined
    else if (this.running === undefined) this.running = this.running_chat(take, chat)
  }

  private chat_to_send(chat: ChatLine | null): string | null | undefined {
    if (this.running !== undefined) return this.running
    return chat === null ? undefined : chat_of(chat)
  }

  private running_chat(take: TalkTake, chat: ChatLine | null): string | null | undefined {
    if (typeof take.held_chat !== 'function') return chat === null ? undefined : chat_of(chat)
    const live = take.live_chat?.get()
    if (typeof live === 'string') return live
    return chat === null ? undefined : chat_of(chat)
  }

  private chat_moved(take: TalkTake, chat: ChatLine): void {
    const id = chat_of(chat)
    if (typeof take.held_chat === 'function') {
      for (const held of take.held?.get() ?? []) {
        const bound = take.held_chat(held.id)
        if (typeof bound === 'string') this.take_chats.set(held.id, bound)
      }
      if (id !== null) {
        if (this.running === null) this.running = id
        for (const [take_id, bound] of this.take_chats) {
          if (bound === null) this.take_chats.set(take_id, id)
        }
      }
      return
    }
    const moved = (bound: string | null) => (bound === null) !== (id === null)
    if (this.running !== undefined && moved(this.running)) this.running = id
    for (const [take_id, bound] of this.take_chats) {
      if (moved(bound)) this.take_chats.set(take_id, id)
    }
  }

  private take_here(chat: ChatLine): boolean {
    return this.running !== undefined && chat_same(this.running, chat)
  }

  private stopped_waiting(chat: ChatLine): string | undefined {
    return this.stopped.find((id) => {
      const to = this.take_chats.get(id)
      return to !== undefined && chat_same(to, chat)
    })
  }

  // Ends the listening the person began: what the take holds stays to go by itself.
  private mic_close(
    board: AutoSend['board'],
    microphone: ChatMicrophone | null,
    chat: ChatLine,
  ): void {
    if (microphone !== null) return microphone.close()

    if (board === null || board.take.phase.get() !== 'running') return

    this.stop_held(board.take, chat)
  }

  // The take so far goes, and, `on`, another goes on from where it ended.
  private async take_go(
    chat: ChatLine,
    { take, editor }: NonNullable<AutoSend['board']>,
    on: boolean,
  ) {
    const mode = take.mode?.get() ?? 'sketch'
    this.ear.forget()
    take.stop()
    this.held_ids = new Set(take.held.get().map(({ id }) => id))
    const held = take.held.get().at(-1)
    const own = chat_of(chat)
    if (held !== undefined) this.bind_take(take, held.id, own)
    this.running = own
    if (on) take.start(editor, mode)

    if (held !== undefined && !(await this.held_go(chat, take, held))) {
      if (!this.stopped.includes(held.id)) this.stopped.unshift(held.id)
    }
  }

  // Refused, it waits in the chat as a stopped take does, for the Send that is there.
  private async held_go(chat: ChatLine, take: TalkTake, held: TalkHeld): Promise<boolean> {
    const sig = this.host.signal()
    const ready = await held.board_ready
    if (sig.aborted || !this.active) return false
    if (ready === false || !take.held.get().some((one) => one.id === held.id)) return true
    const to = this.take_chats.get(held.id)
    if (to === undefined || page_hidden()) return false
    if (!chat_same(to, this.chat)) return false

    const in_flight = sending_takes.get(take) ?? new Set<string>()
    if (in_flight.has(held.id)) return false
    in_flight.add(held.id)
    sending_takes.set(take, in_flight)
    try {
      const text = lane_addressed(takes_text([held.id]), chat.agents, chat.lane)
      const outcome = await chat.aside(text, undefined, () => undefined)
      if (outcome.kind !== 'refused') take.sent([held.id])
      return true
    } finally {
      in_flight.delete(held.id)
      if (in_flight.size === 0 && sending_takes.get(take) === in_flight) sending_takes.delete(take)
    }
  }

  // A take the person stopped goes once, with what was drawn while it ran, unless sent already.
  private async stopped_go(chat: ChatLine, take: TalkTake): Promise<boolean> {
    const id = this.stopped_waiting(chat)
    if (id === undefined) return false
    const held = take.held.get().find((one) => one.id === id)
    if (held !== undefined) return this.stopped_held(chat, take, held, id)
    this.stopped_gone(id)
    return true
  }

  private async stopped_held(
    chat: ChatLine,
    take: TalkTake,
    held: TalkHeld,
    id: string,
  ): Promise<boolean> {
    const sig = this.host.signal()
    const sent = [...this.ink.keys()]
    this.sending = true
    try {
      if (!(await this.held_go(chat, take, held))) return true
      this.stopped_gone(id)
      if (sig.aborted || !this.active) return true
      this.forget(sent)
      this.sent_ms = this.host.elapsed_ms()
    } finally {
      this.sending = false
    }
    return true
  }

  private stopped_gone(id: string): void {
    const at = this.stopped.indexOf(id)
    if (at >= 0) this.stopped.splice(at, 1)
  }

  // Only drawn: the strokes, what they are about, and a picture of them.
  private async ink_go(
    chat: ChatLine,
    editor: Editor,
    ink: readonly TLShapeId[],
    marked: readonly TLShapeId[],
  ): Promise<boolean> {
    const ids = [...ink, ...marked].slice(0, selection_count_max)
    const sig = this.host.signal()
    const picture = await this.picture(editor, ink, marked)
    if (sig.aborted || !this.active || page_hidden()) return false
    let selection: Selection | undefined
    try {
      selection = selection_of(editor, this.session, ids)
    } catch (error) {
      // More than a message names: the picture carries it. With no picture, no look could
      // ever send these strokes: they leave the queue instead of failing every time.
      if (!(error instanceof SendError)) throw error
      if (picture === undefined) {
        this.ink_forget(ink)
        return false
      }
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
