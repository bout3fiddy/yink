// What the agent has marked on the canvas, read from the chat this page already holds: the
// comments its newest answer pinned to shapes, and the shapes it says it is working on
// (`shared/agent_marks.ts`). A comment stays until the reader resolves it on this device, or
// the agent pins new ones.

import { atom } from 'tldraw'
import { assert } from '../shared/assert'
import { answer_pinned, status_focus, type Focus } from '../shared/agent_marks'
import { agent_messages_max, type AgentMessage, type ChatItem } from '../shared/board_chat'
import { comments_max } from '../shared/shape_comments'
import { event_state_terminal, events_count_max } from '../shared/whiteboard'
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

// Every answer sequence currently present in the chat, and those that pin comments.
function chat_seqs(
  items: readonly ChatItem[],
  messages: readonly AgentMessage[],
): { pinning: Set<number>; max_seen: number } {
  const pinning = new Set<number>()
  let max_seen = 0

  for (const message of messages) {
    if (message.answer_seq > max_seen) max_seen = message.answer_seq
    if (answer_pinned(message.text) !== null) pinning.add(message.answer_seq)
  }

  for (const item of items) {
    if (item.answer_seq === null) continue
    if (item.answer_seq > max_seen) max_seen = item.answer_seq
    const ended = event_state_terminal(item.state) && item.reply !== null
    if (ended && answer_pinned(item.reply!) !== null) pinning.add(item.answer_seq)
  }

  assert(pinning.size <= items.length + messages.length, 'only chat answers can pin')
  return { pinning, max_seen }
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
// The chat holds at most events_count_max + agent_messages_max answers at once, so keeping up to
// that many older entries preserves every live pinning answer and any fresher tab while staying
// strictly bounded (formal/Marks.tla).
const kept_older_max = events_count_max + agent_messages_max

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

function entry_priority(
  entry: Kept,
  kept_seq: number,
  pinning: ReadonlySet<number>,
  max_seen: number,
): number {
  if (entry.seq > max_seen) return 0
  if (entry.seq === kept_seq) return 1
  if (pinning.has(entry.seq)) return 2
  return 3
}

function packed_entries(packed: Stored): Kept[] {
  const head: Kept = { seq: packed.seq, resolved: packed.resolved }
  return packed.older ? [head, ...packed.older] : [head]
}

function stored_pack(
  kept: Kept,
  entries: readonly Kept[],
  pinning: ReadonlySet<number>,
  max_seen: number,
  loaded: boolean,
): Stored {
  const by_seq = new Map<number, Kept>()
  by_seq.set(kept.seq, kept)

  for (const entry of entries) {
    if (entry.seq === kept.seq || entry.resolved.length === 0) continue
    if (loaded && entry.seq <= max_seen && !pinning.has(entry.seq)) continue

    const prior = by_seq.get(entry.seq)
    const resolved = prior
      ? [...new Set([...prior.resolved, ...entry.resolved])]
      : entry.resolved
    assert(resolved.length <= comments_max, 'merged resolutions fit the comment bound')
    by_seq.set(entry.seq, { seq: entry.seq, resolved })
  }

  let highest = kept

  for (const entry of by_seq.values()) {
    if (entry.seq > highest.seq) highest = entry
  }

  const rest: Kept[] = []

  for (const entry of by_seq.values()) {
    if (entry.seq !== highest.seq) rest.push(entry)
  }

  rest.sort((a, b) => {
    const tier =
      entry_priority(a, kept.seq, pinning, max_seen) -
      entry_priority(b, kept.seq, pinning, max_seen)
    return tier !== 0 ? tier : b.seq - a.seq
  })
  const older = rest.slice(0, kept_older_max)
  assert(older.length <= kept_older_max, 'stored older sequences stay bounded')
  return older.length > 0 ? { ...highest, older } : highest
}

export class AgentMarks {
  readonly marks = atom<Marks>('agent marks', marks_none)
  readonly open = atom<string | null>('agent note open', null)
  private readonly key: string
  private kept: Kept
  private memory: Kept[]
  private loaded = false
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
    this.memory = read.ok ? kept_all_parse(read.value) : []
    this.kept = this.memory[0] ?? kept_none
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
    const saved = read.ok ? kept_all_parse(read.value) : []
    const entries = [...this.memory, ...saved]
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
    this.loaded = items !== null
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
    const { pinning, max_seen } = chat_seqs(this.items, this.messages)
    const packed = stored_pack(kept, entries, pinning, max_seen, this.loaded)
    this.memory = packed_entries(packed)

    if (readable) {
      try {
        this.storage()?.setItem(this.key, JSON.stringify(packed))
      } catch {
        // A device that cannot store shows the note again after a reload.
      }
    }

    this.read(this.loaded ? this.items : null, this.messages)
  }
}
