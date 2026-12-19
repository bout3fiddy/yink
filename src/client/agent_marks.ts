// What the agent has marked on the canvas, read from the chat this page already holds: the
// comments its newest answer pinned to shapes, and the shapes it says it is working on
// (`shared/agent_marks.ts`). A comment stays until the reader resolves it on this device, or
// the agent pins new ones.

import { atom } from 'tldraw'
import { assert } from '../shared/assert'
import { answer_pinned, status_focus, type Focus } from '../shared/agent_marks'
import type { AgentMessage, ChatItem } from '../shared/board_chat'
import { comments_max } from '../shared/shape_comments'
import { event_state_terminal } from '../shared/whiteboard'
import { thread_working } from './chat_thread'

export type Note = {
  readonly key: string
  readonly n: number
  // How many the answer pinned, resolved or not.
  readonly of: number
  readonly ids: readonly string[]
  readonly text: string
}

export type Marks = {
  // The answer the notes came with, by its place among the board's answers. Zero for none.
  readonly seq: number
  readonly notes: readonly Note[]
  readonly focus: Focus | null
  // Who pinned the notes and who is at work, by name, where the board knows; and the board's
  // agents in the order they joined, which gives each its colour and creature.
  readonly by: string | null
  readonly focus_by: string | null
  readonly agents: readonly string[]
}

export const marks_none: Marks = {
  seq: 0,
  notes: [],
  focus: null,
  by: null,
  focus_by: null,
  agents: [],
}

type Said = { readonly seq: number; readonly text: string; readonly by: string | null }

// The newest words the agent has said that pin comments, wherever it said them.
function said_newest(items: readonly ChatItem[], messages: readonly AgentMessage[]): Said | null {
  const said: Said[] = messages.map((message) => ({
    seq: message.answer_seq,
    text: message.text,
    by: message.author?.label ?? null,
  }))

  for (const item of items) {
    const ended = event_state_terminal(item.state) && item.reply !== null

    const by = item.claim?.label ?? null

    if (ended && item.answer_seq !== null) {
      said.push({ seq: item.answer_seq, text: item.reply!, by })
    }
  }

  const pinning = said.filter((answer) => answer_pinned(answer.text) !== null)
  assert(pinning.length <= said.length, 'only what was said can pin')
  return pinning.reduce<Said | null>((a, b) => (a === null || b.seq > a.seq ? b : a), null)
}

export function marks_read(
  items: readonly ChatItem[],
  messages: readonly AgentMessage[],
  resolved: readonly number[],
  agents: readonly string[] = [],
): Marks {
  const newest = said_newest(items, messages)
  const comments = newest === null ? [] : answer_pinned(newest.text)!.comments
  const working = thread_working(items)
  const focus = working?.status ? status_focus(working.status) : null
  const notes = comments
    .map((comment, index) => ({
      ...comment,
      n: index + 1,
      of: comments.length,
      key: `${newest!.seq}:${index + 1}`,
    }))
    .filter((note) => !resolved.includes(note.n))
  assert(notes.length <= comments_max, 'one answer pins a bounded number of comments')
  return {
    seq: newest?.seq ?? 0,
    notes,
    focus: focus !== null && focus.ids.length > 0 ? focus : null,
    by: newest?.by ?? null,
    focus_by: working?.claim?.label ?? null,
    agents,
  }
}

type Store = Pick<Storage, 'getItem' | 'setItem'>
type Kept = { seq: number; resolved: number[] }
type Stored = Kept & { older?: Kept[] }

const kept_none: Kept = { seq: 0, resolved: [] }
// Keep the highest answer sequence plus a bounded tail of recently resolved older sequences so a
// retired pinning message or stale tab never loses resolutions or clobbers a newer answer.
const kept_older_max = 7

function kept_entry_read(raw: unknown): Kept | null {
  if (raw === null || typeof raw !== 'object') return null

  const kept = raw as Partial<Kept>
  const numbers = Array.isArray(kept.resolved) ? kept.resolved : null
  const valid =
    numbers !== null &&
    Number.isSafeInteger(kept.seq) &&
    kept.seq! >= 0 &&
    numbers.length <= comments_max &&
    numbers.every((n) => Number.isInteger(n) && n >= 1 && n <= comments_max)
  return valid ? { seq: kept.seq!, resolved: numbers } : null
}

// What this device stored, or nothing for anything else.
export function kept_parse(raw: string | null): Kept {
  assert(raw === null || typeof raw === 'string', 'storage holds text')

  try {
    return kept_entry_read(JSON.parse(raw ?? 'null')) ?? kept_none
  } catch {
    return kept_none
  }
}

function kept_all_parse(raw: string | null): Kept[] {
  assert(raw === null || typeof raw === 'string', 'storage holds text')

  try {
    const parsed = JSON.parse(raw ?? 'null') as (Partial<Stored> & { older?: unknown }) | null
    const head = kept_entry_read(parsed)

    if (head === null) return []

    const entries: Kept[] = head.seq > 0 ? [head] : []
    const older = Array.isArray(parsed?.older) ? parsed.older : []
    const limit = Math.min(older.length, kept_older_max)

    for (let i = 0; i < limit; i += 1) {
      const entry = kept_entry_read(older[i])

      if (entry !== null && entry.seq > 0) entries.push(entry)
    }

    return entries
  } catch {
    return []
  }
}

function resolved_for(entries: readonly Kept[], seq: number): number[] {
  const out: number[] = []

  for (const entry of entries) {
    if (entry.seq === seq) out.push(...entry.resolved)
  }

  return out
}

function stored_pack(kept: Kept, entries: readonly Kept[]): Stored {
  const by_seq = new Map<number, Kept>()
  by_seq.set(kept.seq, kept)

  for (const entry of entries) {
    if (entry.seq === kept.seq || entry.resolved.length === 0) continue

    const prior = by_seq.get(entry.seq)
    const resolved = prior
      ? [...new Set([...prior.resolved, ...entry.resolved])]
      : entry.resolved
    by_seq.set(entry.seq, { seq: entry.seq, resolved })
  }

  let highest = kept

  for (const entry of by_seq.values()) {
    if (entry.seq > highest.seq) highest = entry
  }

  const older: Kept[] = []

  for (const entry of by_seq.values()) {
    if (entry.seq === highest.seq) continue

    if (older.length < kept_older_max) older.push(entry)
  }

  return older.length > 0 ? { ...highest, older } : highest
}

export class AgentMarks {
  readonly marks = atom<Marks>('agent marks', marks_none)
  readonly open = atom<string | null>('agent note open', null)
  private readonly key: string
  private kept: Kept
  private items: readonly ChatItem[] = []
  private messages: readonly AgentMessage[] = []
  private agents: readonly string[] = []

  constructor(
    session: string,
    private readonly storage: () => Store | null = () => window.localStorage,
  ) {
    assert(session.length > 0, 'marks belong to a board')
    this.key = `tldraw-sync.agent-notes.${session}`
    const read = this.stored()
    this.kept = kept_parse(read.ok ? read.value : null)
  }

  private stored(): { ok: true; value: string | null } | { ok: false } {
    try {
      const store = this.storage()
      return store === null ? { ok: false } : { ok: true, value: store.getItem(this.key) ?? null }
    } catch {
      return { ok: false }
    }
  }

  private merged(
    seq: number,
    extra: readonly number[] = [],
  ): { kept: Kept; entries: Kept[]; readable: boolean } {
    const read = this.stored()
    const entries = read.ok ? kept_all_parse(read.value) : []
    const own = this.kept.seq === seq ? this.kept.resolved : []
    const stored = resolved_for(entries, seq)
    const resolved = [...new Set([...own, ...stored, ...extra])]
    assert(resolved.length <= comments_max, 'resolved comments fit the comment bound')
    return { kept: { seq, resolved }, entries, readable: read.ok }
  }

  // The chat as this page now holds it.
  read(
    items: readonly ChatItem[] | null,
    messages: readonly AgentMessage[] = [],
    agents: readonly string[] = this.agents,
  ): void {
    this.items = items ?? []
    this.messages = messages
    this.agents = agents
    const fresh = marks_read(this.items, messages, [], agents)

    // Comments pinned since are new; resolutions from another tab on this device join ours.
    if (fresh.seq > 0) this.kept = this.merged(fresh.seq).kept

    const marks = marks_read(this.items, messages, this.kept.resolved, agents)
    assert(marks.seq === fresh.seq, 'resolving changes no answer')

    if (JSON.stringify(marks) !== JSON.stringify(this.marks.get())) this.marks.set(marks)

    const open = this.open.get()
    if (open !== null && this.visibility(open) === 'hidden') this.open.set(null)
  }

  visibility(key: string) {
    if (!this.marks.get().notes.some((note) => note.key === key)) return 'hidden'
    return this.open.get() === key ? 'viewing' : 'visible'
  }

  toggle(key: string): void {
    this.open.set(this.visibility(key) === 'visible' ? key : null)
  }

  // Read and done with, on this device.
  resolve(note: Note): void {
    assert(note.n >= 1 && note.n <= comments_max, 'a note has its number')
    const seq = this.marks.get().seq

    if (seq <= 0) return

    const { kept, entries, readable } = this.merged(seq, [note.n])
    this.kept = kept

    if (readable) {
      try {
        this.storage()?.setItem(this.key, JSON.stringify(stored_pack(kept, entries)))
      } catch {
        // A device that cannot store shows the note again after a reload.
      }
    }

    this.read(this.items, this.messages)
  }
}
