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
import type { CropDraft } from '../shared/chat_crop'
import { selection_count_max, type Selection } from '../shared/chat_selection'
import { takes_text } from '../shared/take'
import { ear } from './auto_ear'
import { selection_of, SendError } from './chat_delivery'
import { lane_addressed } from './chat_lanes'
import type { AsideOutcome } from './chat_state'
import { capture_crop } from './crop_capture'
import { stroke_pick } from './stroke_pick'
import { outlines_of } from './talk_shapes'
import type { TalkTake } from './talk_take'

const tick_ms = 100

// How long a voice rests before its words go, in seconds.
export const rest = {
  asked: 1.2, // something has been asked for
  thinking: 3, // nothing asked yet: they are still getting there
  hanging: 2.8, // stopped on "of" or "the": the longest rest in a real message was 2.5
} as const
const recording_quiet_max_ms = 15_000

// How long a hand rests: twice what it has been resting between these strokes, within bounds.
export const hand = { least: 1.5, most: 4, paper_least: 2.5 } as const

const hanging = [
  ...['a', 'an', 'the', 'of', 'to', 'and', 'or', 'but', 'so', 'for', 'with', 'in', 'on', 'at'],
  ...['by', 'from', 'that', 'which', 'like', 'as', 'if', 'because', 'is', 'are', 'was', 'my'],
  ...['your', 'this', 'these', 'um', 'uh'],
]
const hanging_words = new RegExp(`(?:^|\\s)(?:${hanging.join('|')})[\\s,.…-]*$`, 'iu')

export function voice_rest({ words, asked }: { words: string; asked: boolean }): number {
  if (hanging_words.test(words)) return rest.hanging

  return asked ? rest.asked : rest.thinking
}

// `gaps` are the rests between the strokes so far, in seconds.
export function hand_rest(gaps: readonly number[], on_something: boolean): number {
  const least = on_something ? hand.least : hand.paper_least
  const longest = Math.max(0, ...gaps)
  return Math.min(hand.most, Math.max(least, longest * 2))
}

// The chat as this needs it, given anew as it changes.
type ChatLine = {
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
  readonly send: (picture: CropDraft | undefined) => void
  readonly restart: () => void
}

const is_ink = (record: TLRecord) =>
  record.typeName === 'shape' && (record.type === 'draw' || record.type === 'highlight')

export class AutoSend {
  chat: ChatLine | null = null
  microphone: ChatMicrophone | null = null
  private readonly ink = new Map<TLShapeId, number>()
  private gaps: number[] = []
  private drew_ms = 0
  private spoke_ms = performance.now()
  private sending = false
  private readonly close: () => void

  constructor(
    readonly session: string,
    readonly editor: Editor,
    readonly take: TalkTake,
  ) {
    const unlisten = editor.store.listen(({ changes }) => {
      const drawn = Object.values(changes.added).filter(is_ink)
      const changed = Object.values(changes.updated).filter(([, to]) =>
        this.ink.has(to.id as TLShapeId),
      )
      const now = performance.now()
      if (drawn.length && this.ink.size) this.gaps.push((now - this.drew_ms) / 1000)
      if (drawn.length || changed.length) this.drew_ms = now
      for (const { id } of drawn) this.ink.set(id as TLShapeId, now)
      for (const id of Object.keys(changes.removed)) this.ink.delete(id as TLShapeId)
    }, { source: 'user', scope: 'document' })
    const timer = window.setInterval(() => void this.judge(), tick_ms)
    ear.open(session)
    take.sends_itself = true
    this.close = () => {
      unlisten()
      window.clearInterval(timer)
      ear.shut()
      take.sends_itself = false
    }
  }

  dispose = (): void => this.close()

  private forget(): void {
    ear.forget()
    this.ink.clear()
    this.gaps = []
    this.spoke_ms = performance.now()
  }

  // What the strokes are about: the shapes they cross or go round.
  private marked(): TLShapeId[] {
    const about = outlines_of(this.editor, [...this.ink.keys()]).flatMap(
      ({ points }) => stroke_pick(this.editor, points).ids,
    )
    return [...new Set(about)].map((id) => id as TLShapeId).filter((id) => !this.ink.has(id))
  }

  private async judge(): Promise<void> {
    const { take, microphone, chat } = this
    const phase = take.phase.get()
    const talking = phase === 'running' || microphone !== null
    if (this.sending || chat === null || !chat.free || phase === 'starting') return

    const now = performance.now()
    const heard = talking ? ear.heard() : null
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

    if (said) {
      const needed = voice_rest(heard)
      if (heard.speaking || heard.quiet < needed) return
    }
    const marked = this.ink.size ? this.marked() : []
    if (this.ink.size) {
      const down = this.editor.inputs.getIsDragging() || this.editor.isIn('draw.drawing')
      const needed = said ? hand.least : hand_rest(this.gaps, marked.length > 0)
      if (down || (now - this.drew_ms) / 1000 < needed) return
    }

    this.sending = true
    try {
      if (phase === 'running') await this.take_go(chat)
      else if (microphone !== null && said) microphone.send(await this.picture(marked))
      else if (!(await this.ink_go(chat, marked))) return void (this.drew_ms = performance.now())
      this.forget()
    } finally {
      this.sending = false
    }
  }

  // The take so far goes, and another goes on from where it ended.
  private async take_go(chat: ChatLine): Promise<void> {
    const { take, editor } = this
    take.stop()
    const held = take.held.get().at(-1)
    take.start(editor)

    if (held === undefined) return

    const text = lane_addressed(takes_text([held.id]), chat.agents, chat.lane)
    const outcome = await chat.aside(text, undefined, () => undefined)

    // Refused, it waits in the chat as a stopped take does, for the Send that is there.
    if (outcome.kind !== 'refused') take.sent([held.id])
  }

  // Only drawn: the strokes, what they are about, and a picture of them.
  private async ink_go(chat: ChatLine, marked: readonly TLShapeId[]): Promise<boolean> {
    const ids = [...this.ink.keys(), ...marked].slice(0, selection_count_max)
    const picture = await this.picture(marked)
    let selection: Selection | undefined
    try {
      selection = selection_of(this.editor, this.session, ids)
    } catch (error) {
      // More than a message names: the picture carries it.
      if (!(error instanceof SendError) || picture === undefined) throw error
    }
    const text = lane_addressed('', chat.agents, chat.lane)
    const outcome = await chat.aside(text, selection, () => undefined, picture)
    return outcome.kind !== 'refused'
  }

  // The strokes and what they are about, as the person sees them; none where none can be made.
  private async picture(marked: readonly TLShapeId[]): Promise<CropDraft | undefined> {
    const { editor, session } = this
    const ids = [...this.ink.keys(), ...marked]
    const boxes = ids.flatMap((id) => editor.getShapePageBounds(id) ?? [])
    if (this.ink.size === 0 || boxes.length === 0) return undefined

    const seen = editor.getViewportScreenBounds()
    const around = Box.Common(boxes).expandBy(32)
    const from = editor.pageToScreen(around.point)
    const to = editor.pageToScreen({ x: around.maxX, y: around.maxY })
    const x = Math.ceil(Math.max(from.x, seen.minX))
    const y = Math.ceil(Math.max(from.y, seen.minY))
    const w = Math.floor(Math.min(to.x, seen.maxX)) - x
    const h = Math.floor(Math.min(to.y, seen.maxY)) - y
    return capture_crop(editor, session, new Box(x, y, w, h)).catch(() => undefined)
  }
}
