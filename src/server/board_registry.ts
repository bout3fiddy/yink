// The board sessions: which boards exist, what each is called, and which are open in memory.
// Every board is a whole `Board` of its own, with its own sync room, journal, chat and image,
// so nothing one page or agent does to a board can reach another. There is no active board on
// the server: every request names the board it is about.
//
// The registry is a small file in the data directory, written whole and atomically, before the
// change it records is served. A missing registry is safe only on a fresh root. Never invent a
// list that might hide an existing board, its history or a binding.
//
// Boards are opened on first use, and closed again once nobody has used one for ten minutes
// (`boards_close_idle`). Every listed board has a place in memory, so the list's own limit
// bounds them and none is refused for want of one. What Home shows of a closed board is kept
// (board_summary.ts), so that Home never opens a board to show it.

import { createHmac } from 'node:crypto'
import { asleep_max } from './agent_sleep'
import { BoardEvents, handoff_change_max, type HandoffCut } from './board_events'
import {
  initial_member,
  member_chat,
  member_id_valid,
  member_label_valid,
  member_saved,
  member_valid,
  type BoardMember,
} from '../shared/board_member'
import { rosters_read, roster_size, roster_bytes_max, type Rosters } from './board_members'
import { scoped_key } from './whiteboard_keys'
import { assert, AssertionError } from '../shared/assert'
import {
  board_default_id,
  board_id_pattern,
  board_name_clean,
  board_name_saved,
  board_namers,
  board_unnamed,
  type BoardNamer,
  type BoardSession,
} from '../shared/board_session'
import {
  project_height,
  project_id_pattern,
  project_of,
  project_path,
  project_placed,
  projects_consistent,
  projects_removed,
  projects_within,
  arranged_consistent,
  board_placed,
  boards_loose,
  boards_rearranged,
  project_placed_at,
  projects_in,
  type BoardProject,
} from '../shared/board_project'
import {
  board_name_length_max,
  board_projects_count_max,
  board_sessions_count_max,
  project_depth_max,
} from '../shared/constants'
import {
  credential_pattern,
  events_count_max,
  owner_pattern,
  request_id_pattern,
} from '../shared/whiteboard'
import type { BoardEvent } from '../shared/whiteboard'
import {
  helpers_at_work,
  helpers_same,
  helpers_valid,
  type HelpersReport,
} from '../shared/agent_helpers'
import { grant_open, type Grant } from './grant'
import type { Time } from '../shared/time'
import { Board, type AnswerElapsed } from './board'
import { board_summary, type BoardSummary } from './board_summary'
import { summaries_read, summaries_write } from './summaries_store'
import { FollowStore } from './follow_store'
import { TodoStore } from './todo_store'
import { BoardStream } from './board_stream'
import { ChangeBell } from './change_bell'
import { gif_words } from './gif_words'
import { workflows_board_remove, type Workflows } from './workflow_store'
import { Starts } from './starts'
import { AsksAway, type AskAway } from './asks_away'
import { WorkflowHost } from './workflow_host'
import { generation_valid } from '../shared/generation'
import {
  BoardFileError, envelope_decode, envelope_encode, StorageError, type Disk,
} from './storage'

export type RegistryEnvironment = {
  readonly time: Time

  // The data directory: the registry and the default board's files.
  readonly disk: Disk

  // The directory of a board other than the default one. Called only when it is opened.
  disk_board(id: string): Disk

  disk_remove(id: string): void
  disk_unlisted_remove?(listed: ReadonlySet<string>): void
  disk_exists(id: string): boolean
  root_unused(): boolean

  // A new random id of sixteen hex digits. Replaceable, so a simulation can be replayed.
  id_create(): string
}

export type BoardLookup = { kind: 'board'; board: Board } | BoardLookupFailure
export type BoardLookupFailure =
  { kind: 'not_found' } | { kind: 'damaged'; message: string }

export type CreateResult = { kind: 'created'; session: BoardSession } | { kind: 'full' }
export type LinkResult = CreateResult
export type RenameResult = { kind: 'renamed'; session: BoardSession } | { kind: 'not_found' }

export type ProjectResult =
  | { kind: 'project'; project: BoardProject }
  | { kind: 'full' }
  | { kind: 'not_found' }
  | { kind: 'stale' }
  | { kind: 'too_deep' }

// A project moved into itself, or into a project inside it, is `inside`.
export type ProjectMoveResult = ProjectResult | { kind: 'inside' }
export type MemberChange<T extends BoardMember | null> =
  | 'unavailable'
  | 'membership_changed'
  | 'invalid_label'
  | 'members_full'
  | { member: T }
export type MoveResult =
  | { kind: 'moved'; project: BoardProject | null }
  | { kind: 'not_found' }
  | { kind: 'stale' }
  | { kind: 'home' }

// A place is meaningful even when the parent stays the same.
function placement(from: string | null, to: string | null, index?: number) {
  assert(to === null || project_id_pattern.test(to), 'the destination is a project or none')
  assert(index === undefined || (Number.isInteger(index) && index >= 0), 'a place is counted')
  if (index !== undefined) return { kind: 'place', index } as const
  return { kind: from === to ? 'unchanged' : 'file' } as const
}

const file_name = 'sessions.registry'
const attached_format = 'tldraw-sync.sessions.v5'
const members_format = 'tldraw-sync.sessions.v7'
const interrupted_format = 'tldraw-sync.sessions.v6'

// A registry that holds projects, or an order a person gave their boards, says so in its
// format, and names in `base` the format it would otherwise have. A daemon from before
// either refuses the file instead of writing it back without them. With neither the file is
// exactly what it was before.
const projects_format = 'tldraw-sync.sessions.v9'

// Projects inside projects: a project in another names it as its `parent`. A registry with
// none is written in the projects format, byte for byte as before.
const nested_format = 'tldraw-sync.sessions.v10'

// The first projects format: a project kept one board on top and listed the rest newest
// first. It is read into the order it showed, and never written.
const kept_format = 'tldraw-sync.sessions.v8'

// `pairing` names the owner a retired chat credential was signed for. Registries keep it so
// that older and newer daemons read and write the same assignment history.
type Term = { epoch: string; pairing: string; cut?: HandoffCut }
type Terms = ReadonlyMap<string, Term>
type Confirmation = { revision?: unknown; leave?: unknown; displace?: unknown; interrupt?: unknown }
const native_format = 'tldraw-sync.sessions.v4'
const registry_format = 'tldraw-sync.sessions.v3'
const permanent_home_format = 'tldraw-sync.sessions.v2'
const legacy_format = 'tldraw-sync.sessions.v1'
const label = '-'

// Ten random hex digits plus a non-repeating allocation number. Addresses are public;
// host and event credentials remain separate secrets. Never wrap the allocation number.
const allocation_max = 0xffffff
type Allocation = { serial: number; legacy: readonly string[] }
const allocation_initial = (): Allocation => ({ serial: 0, legacy: [] })

// A board nobody has used for this long is closed (`boards_close_idle`).
export const board_idle_close_ms = 10 * 60_000

function member_placeholder(used: ReadonlySet<string>): string {
  let count = 1
  let candidate = 'Member'
  while (used.has(candidate.toLowerCase())) {
    count += 1
    assert(count <= used.size + 1, 'a roster has an unused member label')
    candidate = `Member ${count}`
  }
  assert(!used.has(candidate.toLowerCase()), 'a placeholder is an unused label')
  return candidate
}

type RosterLabel = {
  members: unknown[]
  index: number
  member: BoardMember
  taken: Set<string>
}

// A member saved as it was, with a new clean label if cleaning made its own collide with one
// already kept, or with the Agent the owner answers as. Labels that stay apart are left alone.
function member_label_minted(
  member: unknown,
  used: Set<string>,
  taken: Set<string>,
): { kept: unknown; minted: BoardMember | null } {
  let placeholder: string | null = null
  const next = (): string => {
    if (placeholder === null) {
      placeholder = member_placeholder(used)
      used.add(placeholder.toLowerCase())
    }
    return placeholder
  }
  const saved = member_saved(member, next)
  if (saved === null) return { kept: member, minted: null }
  let label = saved.label
  if (taken.has(label)) {
    if (saved.chat !== undefined) used.add(saved.chat.toLowerCase())
    label = member_placeholder(used)
    used.add(label.toLowerCase())
  }
  assert(label !== saved.chat, 'a label never is the chat it carries')
  const kept: BoardMember =
    saved.chat === undefined ? { id: saved.id, label } : { id: saved.id, label, chat: saved.chat }
  taken.add(label)
  used.add(label.toLowerCase())
  assert(member_valid(kept), 'a saved member is whole')
  return { kept, minted: label !== saved.label || placeholder !== null ? kept : null }
}

// A repaired or renamed label may be longer than the one saved: a roster near its byte limit
// gives the space back by shortening those labels alone, so every saved member stays.
function labels_shrink(entries: readonly RosterLabel[], excess_bytes: number): number {
  const signs = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
  let excess = excess_bytes
  for (const entry of entries) {
    if (excess <= 0) break
    const before = Buffer.byteLength(JSON.stringify(entry.member))
    const chat = entry.member.chat
    const base = entry.member.label
    assert(base.length >= 1, 'a kept label shows a word')
    const okay = (one: string): boolean =>
      member_label_valid(one) && !entry.taken.has(one) && one !== chat
    for (let length_max = Math.max(1, base.length - excess); length_max < base.length;
      length_max += 1) {
      let label: string | null = null
      for (let length = length_max; length >= 1; length -= 1) {
        const prefix = base.slice(0, length).trim()
        if (okay(prefix)) { label = prefix; break }
      }
      for (let length = 1; length <= Math.min(length_max, 2) && label === null; length += 1) {
        for (let value = 0; value < signs.length ** length && label === null; value += 1) {
          let candidate = ''
          let rest = value
          while (candidate.length < length) {
            candidate += signs[rest % signs.length]
            rest = Math.floor(rest / signs.length)
          }
          if (okay(candidate)) label = candidate
        }
      }
      if (label === null) continue
      const next: BoardMember =
        chat === undefined ? { id: entry.member.id, label } : { id: entry.member.id, label, chat }
      assert(member_valid(next), 'a shortened label is whole')
      entry.members[entry.index] = next
      entry.taken.add(label)
      entry.member = next
      excess -= before - Buffer.byteLength(JSON.stringify(next))
      break
    }
  }
  assert(excess > 0 || entries.every((entry) => member_valid(entry.member)), 'shrunk stays whole')
  return excess
}

function rosters_saved(input: unknown, owners: ReadonlyMap<string, string>): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input
  const saved: Record<string, unknown> = {}
  const minted: RosterLabel[] = []
  let bytes = 0
  for (const [id, value] of Object.entries(input)) {
    const roster = value as { members?: unknown } | null
    if (!Array.isArray(roster?.members)) { saved[id] = value; continue }
    const used = new Set<string>()
    for (const member of roster.members) {
      const label = (member as { label?: unknown } | null)?.label
      if (typeof label !== 'string') continue
      used.add(label.toLowerCase())
      const clean = board_name_saved(label, 64)
      if (clean !== null && clean.length > 0) used.add(clean.toLowerCase())
    }
    const taken = new Set<string>()
    if (owners.has(id)) taken.add(initial_member.label)
    const members: unknown[] = []
    for (const member of roster.members) {
      const result = member_label_minted(member, used, taken)
      if (result.minted !== null) {
        minted.push({ members, index: members.length, member: result.minted, taken })
      }
      members.push(result.kept)
    }
    if (members.length > 0) bytes += Buffer.byteLength(JSON.stringify(members))
    saved[id] = { ...roster, members }
  }
  assert(Object.keys(saved).length === Object.keys(input).length, 'cleaning keeps every roster')
  assert(Number.isSafeInteger(bytes) && bytes >= 0, 'a roster is measured in bytes')
  if (bytes > roster_bytes_max) labels_shrink(minted, bytes - roster_bytes_max)
  return saved
}

function without_deleted<T>(records: ReadonlyMap<string, T>, deleted: string | null) {
  if (deleted === null || !records.has(deleted)) return records

  const next = new Map(records)
  next.delete(deleted)
  assert(next.size === records.size - 1, 'deletion retires only this board')
  assert(!next.has(deleted), 'the deleted board retains no authority')
  return next
}

// What the agents asleep (agents_asleep.ts) hear of: a listener joining or leaving, requests
// ready, a member removed.
export type AgentsWatch = {
  readonly awake?: (session: string, member: string) => void
  readonly capacity_filled?: () => void
  readonly capacity_freed?: () => void
  readonly left?: (session: string, member: string) => void
  readonly ready?: (session: string) => void
  readonly removed?: (session: string, member: string) => void
}

export class BoardRegistry {

  // Rung after the boards, their agents, their answers or the workflows change (http_news.ts).
  readonly news = new ChangeBell()

  // Open boards, least recently used first: a lookup moves its board to the end.
  private readonly boards = new Map<string, Board>()

  // When each open board was last asked for, or last found in use.
  private readonly used_ms = new Map<string, number>()

  // What Home shows of each closed board, until it opens again: kept on the disk too
  // (summaries_store.ts), and read back from it once, the first time one is asked for.
  private readonly summaries = new Map<string, BoardSummary>()
  private summaries_loaded = false
  private readonly reconcile_needed = new Set<string>()
  private readonly listener_activity = new Map<string, number>()
  private readonly members_since_ms = new Map<string, number>()
  private registry_writes = 0
  private readonly listeners = new Map<string, {
    notify: (detached: boolean) => void
    since_ms: number
    phase: 'awake' | 'sleeping'

    // The agent's helpers at work, as its host last said: kept with its listener, so they go
    // with the host that told of them. `helpers_step_ms` begins at the report's start and
    // advances only on actual report changes, never on retries or reads.
    helpers?: HelpersReport
    helpers_step_ms?: number
  }>()

  // Agents asleep with no process (agent_sleep.ts): still on the board, and woken by a request.
  private readonly asleep = new Set<string>()

  // What agents asked on other boards, for the chats of the boards they are of. Journals not
  // read since the start are read the first time a chat asks.
  private readonly asks = new AsksAway()
  private asks_read = false
  private agents: AgentsWatch = {}

  agents_watch(watch: AgentsWatch): void {
    assert(Object.keys(this.agents).length === 0, 'one watch on the agents')
    this.agents = watch
    assert(this.asleep.size === 0, 'the sleeping are known only once watched')
  }

  asleep_set(session: string, member: string, asleep: boolean): void {
    const id = `${session}:${member}`
    assert(!asleep || this.members(session).some((m) => m.id === member), 'only members sleep')

    if (this.asleep.has(id) === asleep) return

    if (asleep) this.asleep.add(id)
    else this.asleep.delete(id)

    assert(this.asleep.size <= asleep_max, 'the sleeping fit the service budget')
    this.listeners_told(session)
  }

  // On the board for the person: listening, or asleep with nothing running until asked.
  present(session: string, member: string): boolean {
    const asleep = this.asleep.has(`${session}:${member}`)
    assert(!asleep || this.members(session).some((m) => m.id === member), 'the asleep are members')
    assert(this.asleep.size <= asleep_max, 'the sleeping fit the service budget')
    return asleep || this.listening(session, member)
  }

  private readonly agent_grants = new Map<string, Grant>()
  private readonly answers_elapsed_ms = new Map<string, Map<string, AnswerElapsed>>()
  private readonly anchor_wall_ms: number
  private readonly anchor_elapsed_ms: number
  private readonly reopened: boolean

  // A membership lasts across listener reconnects, up to removal or a binding handoff.
  agent_grant(board: string, member: string): Grant {
    const lane = `${board}:${member}`
    let grant = this.agent_grants.get(lane)
    if (!grant) {
      assert(this.member_owner(board, member) !== null, 'a grant belongs to a member')
      grant = grant_open({ kind: 'agent', id: member, board, time: this.clock() })
      this.agent_grants.set(lane, grant)
      assert(this.find(board) !== null, 'an agent works on a listed board')
    }
    return grant
  }

  subscribe(session: string, notify: (detached: boolean) => void, member = 'initial') {
    assert(
      this.members(session).some((m) => m.id === member),
      'only current members subscribe',
    )
    const id = `${session}:${member}`

    if (this.listeners.size >= board_sessions_count_max) return null

    if (this.listeners.has(id)) return null

    const owner = this.member_owner(session, member)
    assert(owner !== null, 'a subscriber has an owner')
    const since_ms = this.members_since_ms.get(id) ?? 0
    const listener = { notify, since_ms, phase: 'awake' as const }
    const release = this.agent_grant(session, member).own(() => notify(true))
    this.listeners.set(id, listener)
    this.asleep.delete(id)
    assert(this.listeners.size <= board_sessions_count_max, 'subscriptions fit the service budget')
    assert(this.listening(session, member), 'a subscriber is listening')
    if (this.listeners.size >= board_sessions_count_max) this.agents.capacity_filled?.()
    this.listeners_told(session)
    this.agents.awake?.(session, member)
    return () => {
      if (this.listeners.get(id) !== listener) {
        this.removed_sweep(session, member, owner)
        return
      }

      release?.()
      this.listener_drop(id)
      assert(!this.listening(session, member), 'one that left is not listening')
      this.listeners_told(session)
      // A host that went to sleep left its record before it closed.
      this.agents.left?.(session, member)
    }
  }

  // Drop any sleep record a detached host wrote after its member's removal or handoff scan.
  removed_sweep(session: string, member: string, owner?: string): void {
    assert(board_id_pattern.test(session), 'a sweep names one board')
    assert(member_id_valid(member), 'a sweep names one member')
    assert(owner === undefined || owner_pattern.test(owner), 'a sweep names a valid owner')

    const named = owner ?? this.member_owner(session, member)
    if (this.member_for_owner(session, named)?.id !== member) {
      this.agents.removed?.(session, member)
    }
  }

  // Readers see both the roster and who is listening. Only an open board has readers.
  private listeners_told(session: string): void {
    const board = this.boards.get(session)
    assert(board === undefined || board.session === session, 'a board hears of its own only')
    board?.events.listeners_changed()
    this.news.ring()
  }

  requests_ready(session: string): void {

    // Notify subscribed consumers in admission order, not members in roster order. A busy
    // listener has no credit; a wake competes only after its private socket connects.
    const prefix = `${session}:`

    for (const [lane, { notify }] of this.listeners) {
      if (lane.startsWith(prefix)) notify(false)
    }

    // What no one listening took may be for an agent asleep.
    this.agents.ready?.(session)
  }

  // A member ended, was displaced, or its board removed: drop any sleeping record it left.
  private gone(session: string, member: string): void {
    this.members_since_ms.delete(`${session}:${member}`)
    assert(!this.listening(session, member), 'one gone listens no more')
    if (this.asleep.delete(`${session}:${member}`)) this.listeners_told(session)
    this.agents.removed?.(session, member)
    assert(!this.present(session, member), 'one gone is not on the board')
  }

  private listener_drop(id: string): boolean {
    const full = this.listeners.size >= board_sessions_count_max
    const had = this.listeners.delete(id)

    if (had && full) this.agents.capacity_freed?.()

    assert(this.listeners.size <= board_sessions_count_max, 'subscriptions fit the service budget')
    assert(!this.listeners.has(id), 'a dropped listener is no longer stored')
    return had
  }

  private detach(session: string, member = 'initial'): void {
    const id = `${session}:${member}`
    const had = this.listener_drop(id)
    const grant = this.agent_grants.get(id)
    this.agent_grants.delete(id)
    grant?.end()
    assert(!this.listeners.has(id), 'a displaced writer cannot subscribe during revocation')

    if (had) this.listeners_told(session)
  }

  listener_seen(id: string): void {
    assert(this.members(id).length > 0, 'only authenticated activity invalidates recovery')
    const next = (this.listener_activity.get(id) ?? 0) + 1
    assert(Number.isSafeInteger(next), 'listener activity cannot wrap')
    this.listener_activity.set(id, next)
  }

  private constructor(
    private readonly environment: RegistryEnvironment,
    readonly generation: string | null,
    private sessions: readonly BoardSession[],
    private owners: ReadonlyMap<string, string>,
    private allocation: Allocation,
    private pending: string | null,
    private saved: Uint8Array | null,
    private terms: Terms,
    private rosters: Rosters,
    private filed: readonly BoardProject[],
    private arranged: readonly string[],
    private readonly incarnation = environment.id_create(),
    readonly follow = new FollowStore(environment.disk, () => environment.id_create()),
    readonly todos = new TodoStore(environment.disk, undefined, (board) =>
      this.find(board) !== null,
    ),
    readonly stream = new BoardStream(environment.disk),
  ) {
    this.anchor_wall_ms = environment.time.now_ms()
    this.anchor_elapsed_ms = environment.time.elapsed_ms()
    this.reopened = saved !== null
  }

  // What the agents of a board asked on other boards, oldest first.
  asks_away(session: string): AskAway[] {
    assert(this.find(session) !== null, 'a listed board has its chat')

    if (!this.asks_read) {
      for (const { id } of this.sessions) this.events_read(id)
      this.asks_read = true
    }

    const away = this.asks.of(session, (board) => this.find(board) !== null)
    assert(away.every(({ event }) => event.asked?.board === session), 'its own agents asked')
    return away
  }

  // A journal read or committed: the chats of the boards whose agents asked there are told.
  private asks_note(id: string, events: readonly BoardEvent[]): void {
    assert(board_id_pattern.test(id), 'a journal noted is of a board named by its id')
    for (const asker of this.asks.note(id, events)) {
      assert(asker !== id, 'a board tells its own readers itself')
      this.boards.get(asker)?.events.listeners_changed()
    }
  }

  private seed_answers(session: string, events: readonly BoardEvent[]): void {
    assert(board_id_pattern.test(session), 'answers belong to a named board')
    assert(events.length <= events_count_max, 'a journal is bounded')
    this.asks_note(session, events)
    let answers = this.answers_elapsed_ms.get(session)
    if (answers === undefined) {
      answers = new Map()
      this.answers_elapsed_ms.set(session, answers)
    }
    for (const event of events) {
      if (event.answer_seq === undefined) continue
      if (answers.get(event.id)?.seq === event.answer_seq) continue
      const wall_ms = event.answered_at_ms ?? event.created_at_ms
      assert(Number.isSafeInteger(wall_ms), 'an answer carries its wall date')
      if (wall_ms > this.anchor_wall_ms && !this.reopened) continue
      const wall_elapsed_ms = this.anchor_elapsed_ms + wall_ms - this.anchor_wall_ms
      answers.set(event.id, {
        seq: event.answer_seq,
        elapsed_ms: Math.min(this.anchor_elapsed_ms, wall_elapsed_ms),
      })
    }
    const live = new Set(events.map((event) => event.id))
    for (const id of [...answers.keys()]) if (!live.has(id)) answers.delete(id)
  }

  answer_elapsed_ms(session: string, event_id: string, answer_seq: number): number | null {
    assert(board_id_pattern.test(session), 'an answer belongs to a named board')
    assert(Number.isSafeInteger(answer_seq), 'an answer has a sequence')
    const found = this.answers_elapsed_ms.get(session)?.get(event_id)
    return found !== undefined && found.seq === answer_seq ? found.elapsed_ms : null
  }

  // Behind the flag `workflows` (workflow_host.ts): nothing of them is read or written until
  // they are opened, and nothing starts while `workflows_on` says the flag is off.
  private workflows_held: WorkflowHost | null = null
  workflows_on: () => boolean = () => true

  private removed_cb: ((id: string) => void) | null = null

  workflows(): Workflows {
    if (this.workflows_held === null) this.workflows_held = new WorkflowHost(this)

    assert(this.stream.opened(), 'the stream is open with the workflows')
    return this.workflows_held.workflows
  }

  // Behind the flag `starts` (starts.ts): read from its file at the first use.
  private starts_held: Starts | null = null

  starts(): Starts {
    this.starts_held ??= new Starts(this)
    assert(this.starts_held !== null, 'the starts are held once read')
    return this.starts_held
  }

  // A removed board's workflows go with its files, under the same pending slot. A file that
  // cannot be read is left to be looked at: the board goes all the same.
  private workflows_board_gone(board: string): void {
    assert(this.find(board) === null, 'only a removed board takes its workflows')
    assert(!this.boards.has(board), 'a removed board is not held open')

    try {
      workflows_board_remove(this.environment.disk, board)
    } catch (error) {
      if (!(error instanceof StorageError)) throw error

      console.error(`${error.message} The workflows of board ${board} were left.`)
    }

    this.workflows_held?.workflows.forget()
  }

  // A fresh id from the registry's own source, which a simulation replays.
  id_create(): string {
    const id = this.environment.id_create()
    assert(board_id_pattern.test(id), 'an id is sixteen hex digits')
    return id
  }

  // The data directory's disk, where the workflows keep their file.
  environment_disk(): Disk {
    assert(typeof this.environment.disk.write_atomic === 'function', 'the disk writes atomically')
    return this.environment.disk
  }

  on_removed(cb: (id: string) => void): () => void {
    assert(typeof cb === 'function', 'a removal listener is a function')
    this.removed_cb = cb
    assert(this.removed_cb === cb, 'a removal listener is registered')
    return () => {
      if (this.removed_cb === cb) this.removed_cb = null
    }
  }

  // The clock, for a timer of the workflows: the registry's, which a simulation keeps.
  clock(): Time {
    assert(typeof this.environment.time.timeout_set === 'function', 'the clock keeps timers')
    return this.environment.time
  }

  // The boards open now, to be noted when the stream opens.
  boards_open(): ReadonlyMap<string, Board> {
    assert(this.boards.size <= this.sessions.length, 'only listed boards are open')
    return this.boards
  }

  // A journal committed: the stream notes it. A write that fails is caught up when the board
  // next opens, as a crash between the two would be.
  stream_note(id: string, events: readonly BoardEvent[]): void {
    assert(events.length <= events_count_max, 'a journal noted is bounded')
    assert(board_id_pattern.test(id), 'a journal noted is of a board named by its id')
    this.asks_note(id, events)

    try {
      this.stream.observe(id, events, this.now_ms())
    } catch (error) {
      if (!(error instanceof StorageError)) throw error

      console.error(`${error.message} The stream notes board ${id} when it next opens.`)
    }

    this.news.ring()
  }

  // A board opened: the stream notes its journal at each commit, and now, to catch up an end
  // a crash kept from it.
  private board_observed(id: string, board: Board): void {
    assert(board.session === id, 'a board is observed under its own id')
    assert(this.boards.get(id) === board, 'only a board held open is observed')
    board.events.observed_by((events) => this.stream_note(id, events))
    this.stream_note(id, board.events.chat().events)
  }

  // A UUIDv7 from the board clock and the registry's ids, so a simulation replays it.
  run_request_id(): string {
    const time = this.now_ms().toString(16).padStart(12, '0')
    const random = this.environment.id_create() + this.environment.id_create()
    assert(/^[0-9a-f]{32}$/u.test(random), 'two ids give the random digits a request id needs')
    const id = `${time.slice(0, 8)}-${time.slice(8)}-7${random.slice(0, 3)}-` +
      `${'89ab'[parseInt(random[3]!, 16) % 4]}${random.slice(4, 7)}-${random.slice(7, 19)}`
    assert(request_id_pattern.test(id), 'a run has a request id')
    return id
  }

  // The time by the boards' own clock, which a simulation keeps.
  now_ms(): number {
    const now_ms = this.environment.time.now_ms()
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'the clock reads a time')
    return now_ms
  }

  // Reads the registry and opens the default board. Damage to either is a StorageError: the
  // caller refuses to start, as it does for a damaged board.
  static open(environment: RegistryEnvironment): BoardRegistry {
    const bytes = environment.disk.read(file_name)
    const state: RegistryState =
      bytes === null
        ? {
            sessions: [session_default()],
            owners: new Map(),
            allocation: allocation_initial(),
            pending: null,
          }
        : registry_read(bytes)
    const marker = environment.disk.read('native.generation')
    const generation = marker === null ? null : new TextDecoder().decode(marker).replace(/\n$/, '')

    if (generation !== null && !generation_valid(generation)) {
      throw new StorageError('Invalid native.generation. Restore the root marker.')
    }

    if (state.generation && state.generation !== generation) {
      throw new StorageError('Native generation does not match the registry. Restore the marker.')
    }

    const registry = new BoardRegistry(
      environment,
      generation,
      state.sessions,
      state.owners,
      state.allocation,
      state.pending,
      bytes,
      state.terms ?? new Map(),
      state.rosters ?? new Map(),
      state.projects ?? [],
      state.arranged ?? [],
    )

    const key = environment.disk.read('whiteboard.key')

    if (key === null && (state.owners.size !== 0 || state.rosters?.size)) {
      throw new StorageError('Linked native root is missing its original whiteboard key.')
    }

    if (key !== null && !credential_pattern.test(new TextDecoder().decode(key))) {
      throw new StorageError('Invalid whiteboard machine key.')
    }

    const opening = generation !== null && !state.generation ? 'activating' : 'reopening'
    registry.prepare_rooms(bytes === null ? 'initializing' : opening)

    registry.cleanup()

    registry.environment.disk_unlisted_remove?.(registry.ids())

    if (registry.find(board_default_id) !== null) {
      const board = Board.open({
        time: environment.time,
        disk: environment.disk,
        session: board_default_id,
        answers_elapsed: registry.answers_elapsed_ms,
      })
      registry.seed_answers(board_default_id, board.events.chat().events)
      registry.boards.set(board_default_id, board)
      registry.board_observed(board_default_id, board)
    }

    assert(registry.pending === null, 'retired files are cleaned before serving')
    assert(registry.boards.size <= 1, 'only the default board opens at start')
    return registry
  }

  private prepare_rooms(phase: 'initializing' | 'activating' | 'reopening'): void {
    const activating = phase === 'activating'
    assert((phase === 'initializing') === (this.saved === null), 'only an empty root starts')
    const env = this.environment
    assert(this.boards.size === 0, 'preflight precedes all room mutations')
    assert(!activating || this.generation !== null, 'only an explicit marker can pin a fence')

    if (activating && this.pending !== null) {
      throw new StorageError('Finish pending cleanup before activation.')
    }

    if (phase === 'initializing') {
      if (!env.root_unused()) throw new StorageError('Missing registry in nonempty native root.')

      assert(this.sessions.length === 1, 'bootstrap lists exactly one room')
      assert(this.sessions[0]?.id === board_default_id, 'bootstrap initializes the home directory')
      Board.initialize_native(env.disk, env.id_create(), env.id_create())
    } else {
      for (const { id } of this.sessions) {
        if (id !== board_default_id && !env.disk_exists(id)) {
          throw new StorageError(`Missing native directory for ${id}.`)
        }

        const disk = id === board_default_id ? env.disk : env.disk_board(id)
        try {
          Board.verify_native(disk, activating)
        } catch (error) {
          // A damaged SQLite file belongs to this board. On a normal restart its
          // lookup reports the damage. Activation still requires every board.
          if (activating || id === board_default_id || !(error instanceof BoardFileError)) {
            throw error
          }
        }
      }
    }

    // Pin a new fence only after every listed room passes its read-only check.
    if (phase !== 'reopening') this.commit(this.sessions)
  }

  list(): readonly BoardSession[] {
    assert(this.sessions.length <= board_sessions_count_max, 'sessions are bounded')
    assert(this.owners.size <= this.sessions.length, 'only listed boards can be owned')
    return this.sessions
  }

  find(id: string): BoardSession | null {
    assert(id.length > 0, 'an id is not empty')
    const session = this.sessions.find((candidate) => candidate.id === id) ?? null
    assert(session === null || board_id_pattern.test(session.id), 'a listed id is well formed')
    return session
  }

  owner(id: string): string | null {
    const owner = this.owners.get(id) ?? null
    assert(owner === null || this.find(id) !== null, 'only listed boards have owners')
    assert(owner === null || id !== board_default_id, 'personal default ink is never claimed')
    return owner
  }

  // A listening agent's host says its helpers at work. Whether it was kept: one not listening
  // has no helpers the board could know of.
  helpers_set(session: string, member: string, report: HelpersReport): boolean {
    assert(helpers_valid(report), 'a report the board takes')
    const listener = this.listeners.get(`${session}:${member}`)
    if (listener === undefined) return false

    const prior = listener.helpers ?? null
    if (!helpers_at_work(report)) {
      listener.helpers_step_ms = 0
    } else if (!helpers_at_work(prior)) {
      listener.helpers_step_ms = report.since_ms
    } else if (!helpers_same(prior, report)) {
      listener.helpers_step_ms = Math.max(report.since_ms, this.now_ms())
    }
    listener.helpers = report
    this.news.ring()
    assert(this.listeners.size <= board_sessions_count_max, 'subscriptions fit the service budget')
    return true
  }

  helpers(session: string, member: string): HelpersReport | null {
    assert(session.length > 0 && member.length > 0, 'a member of a board is asked')
    const report = this.listeners.get(`${session}:${member}`)?.helpers ?? null
    assert(report === null || helpers_valid(report), 'a report kept whole')
    return report
  }

  helpers_step_ms(session: string, member: string): number | undefined {
    assert(session.length > 0 && member.length > 0, 'a member of a board is asked')
    const step_ms = this.listeners.get(`${session}:${member}`)?.helpers_step_ms
    assert(step_ms === undefined || (Number.isSafeInteger(step_ms) && step_ms >= 0), 'step is ms')
    return step_ms
  }

  listening(session: string, member: string) {
    return this.listeners.has(`${session}:${member}`)
  }

  listener_full(): boolean {
    assert(this.listeners.size <= board_sessions_count_max, 'subscriptions fit the service budget')
    return this.listeners.size >= board_sessions_count_max
  }

  sleeping(session: string, member: string): boolean {
    const id = `${session}:${member}`
    const listener = this.listeners.get(id)
    return listener ? listener.phase === 'sleeping' : this.asleep.has(id)
  }

  listener_sleep(session: string, member: string, sleeping: boolean): void {
    const state = this.listeners.get(`${session}:${member}`)
    assert(state !== undefined, 'only a connected listener reports sleep')

    const phase = sleeping ? 'sleeping' : 'awake'
    if (state.phase === phase) return

    state.phase = phase
    this.listeners_told(session)
  }

  listener_since_ms(session: string, member: string): number {
    const since = this.listeners.get(`${session}:${member}`)?.since_ms ?? 0
    assert(Number.isSafeInteger(since) && since >= 0, 'listener join time is valid')
    assert(since === 0 || this.listening(session, member), 'join time matches live listener')
    return since
  }

  managed(id: string) {
    return this.rosters.has(id)
  }

  members(id: string): readonly BoardMember[] {
    const extra = this.rosters.get(id)?.members ?? []
    return this.owners.has(id) ? [initial_member, ...extra] : extra
  }

  member_for_owner(id: string, owner: string | null) {
    if (!owner) return null

    if (this.owners.get(id) === owner) return initial_member

    return this.rosters.get(id)?.members.find((m) => m.id === owner) ?? null
  }

  agent_lost(id: string, member: string): boolean {
    assert(board_id_pattern.test(id), 'a lost agent is on a named board')
    assert(member_id_valid(member), 'a lost agent is a member of the board')
    if (member === 'initial' || !this.members(id).some((m) => m.id === member)) return false
    const raw = this.environment.disk.read('whiteboard.key')
    if (raw === null) return false
    const key = new TextDecoder().decode(raw)
    if (!credential_pattern.test(key) || this.find(id) === null) return false
    const revision = this.membership_revision(key, id)
    return typeof this.change_members(key, id, null, member, revision) !== 'string'
  }

  member_owner(id: string, member: string) {
    if (member === 'initial') return this.owner(id)

    return this.member_for_owner(id, member)?.id === member ? member : null
  }

  // What a body in flight still names: the host it was addressed to. Only a handoff changes
  // it; a chat member arriving or leaving does not. Whether anyone is still linked is not
  // said here, and is asked for on its own.
  host_term(id: string) {
    assert(board_id_pattern.test(id), 'a host term names one board')
    const epoch = this.terms.get(id)?.epoch ?? '-'
    assert(epoch === '-' || credential_pattern.test(epoch), 'a host term names one term')
    return `${epoch}:${this.owner(id) ?? ''}`
  }

  membership_revision(key: string, id: string) {
    const epoch = this.terms.get(id)?.epoch ?? '-'
    const version = this.rosters.get(id)?.version ?? 0
    return createHmac('sha256', key)
      .update(`members:${id}:${epoch}:${version}:${this.owner(id) ?? ''}`)
      .digest('hex')
  }

  // A new identity for a label, at a roster's version, with the chat it carries on if any.
  private member_minted(label: string, version: number, chat: string | undefined): BoardMember {
    const id = `m-${this.environment.id_create()}-${version}`
    const member = chat === undefined ? { id, label } : { id, label, chat }
    assert(member_valid(member), 'a new member can be recovered')
    assert(member_chat(member) === (chat ?? id), 'a new member is in the chat it was given')
    return member
  }

  // A member added may carry on a chat another agent began, named by that agent's id; the caller
  // has checked the name.
  change_members<L extends string | null>(
    key: string,
    id: string,
    label: L,
    remove?: string,
    proof?: string,
    chat?: string,
  ): MemberChange<L extends string ? BoardMember : BoardMember | null> {
    if (!this.find(id) || id === board_default_id) return 'unavailable'

    assert(label !== null || remove !== undefined, 'a membership change names an operation')
    assert(chat === undefined || (label !== null && chat !== label), 'a chat is carried by another')
    const current = this.members(id)

    if (
      remove !== undefined &&
      (proof !== this.membership_revision(key, id) || !current.some((m) => m.id === remove))
    )
      return 'membership_changed'

    if (
      label !== null &&
      (!member_label_valid(label) ||
        current.some((m) => m.id !== remove && m.label.toLowerCase() === label.toLowerCase()))
    )
      return 'invalid_label'

    const room = this.board(id)
    if (room.kind !== 'board') return 'unavailable'

    const roster = this.rosters.get(id)
    const version = (roster?.version ?? 0) + 1

    if (!Number.isSafeInteger(version)) return 'members_full'

    const members = (roster?.members ?? []).filter((m) => m.id !== remove)
    const member = label === null ? null : this.member_minted(label, version, chat)

    if (member) {
      if (member.id === this.owner(id)) return 'membership_changed'

      assert(member_valid(member), 'the generated identity and label can be recovered')
      members.push(member)
    }

    assert(!members.some((m) => m.id === remove), 'the removed identity cannot survive')
    assert(version > (roster?.version ?? 0), 'a replaced identity cannot be minted again')
    const rosters = new Map(this.rosters).set(id, { version, members })

    if (roster_size(rosters) > roster_bytes_max) return 'members_full'

    const owners = new Map(this.owners)

    if (remove === 'initial') owners.delete(id)
    this.commit(this.sessions, owners, this.pending, this.allocation, this.terms, rosters)
    if (member) this.members_since_ms.set(`${id}:${member.id}`, this.now_ms())

    if (remove) {
      this.reconcile_needed.add(id)
      this.detach(id, remove)
      this.gone(id, remove)
      this.reconcile(room.board)
      this.requests_ready(id)
    }
    assert(!remove || !this.member_owner(id, remove), 'a revoked term cannot authenticate')
    assert(!member || this.member_owner(id, member.id) === member.id, 'durable new identity')
    // Joining and ending a member need not open or close a listener.
    this.listeners_told(id)
    return { member } as MemberChange<L extends string ? BoardMember : BoardMember | null>
  }

  private reconcile(board: Board) {
    const { session } = board
    board.events.staffed(this.members(session), (member) => this.listening(session, member))
    board.multiplayer.staffed(this.members(session))

    if (!this.reconcile_needed.has(board.session)) return

    assert(this.rosters.has(board.session), 'only managed boards need member reconciliation')
    board.events.reconcile(this.members(board.session))
    this.reconcile_needed.delete(board.session)
  }

  // Only a host is issued a credential. Chat on a board needs none.
  credential(key: string, id: string, owner: string): string {
    const member = this.member_for_owner(id, owner)
    assert(member !== null, 'only the current binding issues credentials')

    if (member.id !== 'initial') return scoped_key(key, 'member', id, member.id)

    return scoped_key(key, 'host', id, owner, this.terms.get(id)?.epoch)
  }

  private inspect(key: string, session: string, owner: string) {
    const current = [...this.owners].find(([, candidate]) => candidate === owner)?.[0] ?? null
    const previous = this.owner(session)
    const leave = current === session ? null : current
    const displace = previous === owner ? null : previous
    assert(this.saved !== null, 'inspection requires a durable registry')
    assert(this.find(session) !== null, 'inspect only an explicitly selected existing board')
    const revision = createHmac('sha256', key)
      .update(`inspect:${session}:${owner}:`)
      .update(this.saved)
      .digest('hex')
    return { session, leave, displace, revision }
  }

  takeover_managed(session: string, owner: string): boolean {
    assert(this.find(session) !== null, 'takeover names a listed board')
    assert(owner_pattern.test(owner), 'a takeover names a valid owner')
    const current = [...this.owners].find(([, candidate]) => candidate === owner)?.[0] ?? null
    const leave = current === session ? null : current
    return this.rosters.has(session) || (leave !== null && this.rosters.has(leave))
  }

  inspect_deliveries(key: string, session: string, owner: string) {
    const plan = this.inspect(key, session, owner)

    if (this.rosters.has(session) || (plan.leave && this.rosters.has(plan.leave))) return null

    const digest = createHmac('sha256', key)
    digest.update(`interrupt:${this.incarnation}:${this.registry_writes}:${plan.revision}`)
    const deliveries = []
    const interrupted = []
    const cuts = new Map<string, HandoffCut>()

    for (const id of [session, plan.leave]) {
      if (!id) continue

      // Opening a full room saves its restart clock. Inspect only the bounded event journal.
      if (!this.environment.disk_exists(id)) return null

      let journal = this.boards.get(id)?.events

      if (!journal) {
        try {
          journal = BoardEvents.read(this.environment.disk_board(id), this.terms.get(id)?.cut)
        } catch (error) {
          if (error instanceof StorageError) return null

          throw error
        }
      }

      const { counts, cut, deliveries: exposed } = journal.handoff()

      if (this.owner(session) !== owner) {
        for (const event of exposed) interrupted.push({ session: id, ...event })
      }

      const activity = this.listener_activity.get(id) ?? 0
      digest.update(`:${id}:${activity}:${cut.change}:${cut.digest}`)
      deliveries.push({ session: id, ...counts })

      if (counts.queued + counts.received + counts.working > 0) cuts.set(id, cut)
    }

    const revision = digest.digest('hex')
    const recovery =
      cuts.size > 0 && this.owner(session) !== owner
        ? createHmac('sha256', key).update(`interrupt:${revision}`).digest('hex')
        : null
    assert(deliveries.length === (plan.leave ? 2 : 1), 'every affected board is shown')
    assert(cuts.size <= deliveries.length, 'only inspected boards can be interrupted')
    return { public: { ...plan, revision, deliveries, recovery, interrupted }, cuts }
  }

  // Synchronous with inspection and confirmation in the route. Never open or create another
  // room for the displaced owner. The registry rename is the only assignment commit point.
  attach(
    key: string,
    session: string,
    owner: string,
    confirmed: Confirmation,
    prepare?: (revision: string, token: string) => void,
  ) {
    assert(session !== board_default_id, 'a host never claims the personal board')

    if (this.takeover_managed(session, owner)) return 'managed'

    const inspected = this.inspect_deliveries(key, session, owner)

    if (!inspected) return 'damaged'

    const { revision, leave, displace, recovery } = inspected.public

    if (confirmed.revision !== revision) return 'assignment_changed'

    if (confirmed.leave !== leave || confirmed.displace !== displace) {
      return 'confirmation_required'
    }

    assert(leave !== session, 'the destination cannot also be released')

    if (confirmed.interrupt === undefined) return 'confirmation_required'

    if (confirmed.interrupt === null && recovery !== null) return 'in_flight'

    if (confirmed.interrupt !== recovery) return 'assignment_changed'

    if (this.owner(session) === owner) return 'already_bound'

    const handoff = recovery
      ? { kind: 'interrupt' as const, cuts: inspected.cuts }
      : { kind: 'preserve' as const }
    const save = () => prepare?.(revision, scoped_key(key, 'host', session, owner, revision))
    return this.assign(session, owner, revision, leave, handoff, save)
  }

  private assign(
    session: string,
    owner: string,
    revision: string,
    leave: string | null,
    handoff: { kind: 'interrupt'; cuts: ReadonlyMap<string, HandoffCut> } | { kind: 'preserve' },
    prepare: () => void,
  ) {
    assert(this.owner(session) !== owner, 'a new term requires a change of owner')
    if (handoff.kind === 'interrupt') {
      assert(handoff.cuts.size > 0, 'explicit recovery must interrupt at least one delivery')
    }
    const terms = new Map(this.terms)
    const owners = new Map(this.owners)

    for (const id of [session, leave]) {
      if (id === null) continue

      const room = this.board(id)

      if (room.kind !== 'board') return room.kind

      const cut = handoff.kind === 'interrupt' ? handoff.cuts.get(id) : undefined

      if (cut) {
        if (cut.change > handoff_change_max) return 'damaged'

        const actual = room.board.events.handoff().cut

        if (cut.change !== actual.change || cut.digest !== actual.digest) {
          return 'assignment_changed'
        }
      } else if (room.board.events.outstanding().some((e) => !e.unpolled)) return 'in_flight'

      const prior = terms.get(id)
      const pairing = prior?.pairing ?? this.owner(id) ?? owner
      terms.set(id, { ...prior, pairing, epoch: revision, ...(cut ? { cut } : {}) })
    }

    if (leave !== null) {
      assert(owners.get(leave) === owner, 'release only the confirmed current assignment')
      owners.delete(leave)
    }

    owners.set(session, owner)
    assert(new Set(owners.values()).size === owners.size, 'one board per host')
    prepare()
    this.commit(this.sessions, owners, this.pending, this.allocation, terms)

    for (const id of leave === null ? [session] : [session, leave]) {
      this.detach(id)
      this.gone(id, 'initial')
    }

    assert(this.listeners.size <= board_sessions_count_max, 'remaining streams fit the budget')

    if (handoff.kind === 'interrupt') {
      for (const [id, cut] of handoff.cuts) this.boards.get(id)?.events.apply_handoff(cut)
    }

    assert(this.owner(session) === owner, 'a successful attach is durable')
    assert(leave === null || this.owner(leave) === null, 'the previous assignment was released')
    assert(this.terms.get(session)?.epoch === revision, 'new host authority uses the new term')
    return 'attached'
  }

  // An owner has exactly one board. Reopening a binding never allocates a replacement.
  link(owner: string): LinkResult {
    assert(owner_pattern.test(owner), 'a link has a validated owner')

    for (const [id, bound] of this.owners) {
      if (bound !== owner) continue

      const session = this.find(id)
      assert(session !== null, 'a bound board is listed')

      return { kind: 'created', session }
    }

    const result = this.create(null, owner)

    if (result.kind === 'created') assert(this.owner(result.session.id) === owner, 'binding saved')

    return result
  }

  // `project` files the new board at once, in the same write that lists it.
  create(
    name: string | null,
    owner?: string,
    project: string | null = null,
    namer: BoardNamer = 'person',
  ): CreateResult {
    assert(name === null || board_name_clean(name, board_name_length_max) === name, 'clean name')
    assert(project === null || this.project_find(project) !== null, 'a listed project')

    assert(owner === undefined || owner_pattern.test(owner), 'a linked board has a valid owner')
    assert(owner === undefined || !Array.from(this.owners.values()).includes(owner), 'unique owner')

    if (this.sessions.length === board_sessions_count_max) return { kind: 'full' }

    const next = this.id_unused()

    if (next.kind === 'exhausted') {
      throw new StorageError('No unused board address could be allocated.')
    }

    const { id, serial } = next
    assert(id !== this.pending, 'a new room never opens on a pending deletion')
    assert(id !== board_default_id, 'allocation never reuses the root directory')

    // Written before the board is listed: a crash in between leaves an unlisted directory,
    // which `id_unused` never hands out again, and never a listed board that is half native.
    Board.initialize_native(this.environment.disk_board(id), this.environment.id_create(), id)

    const session: BoardSession = {
      id,
      name,
      named_by: name === null ? null : namer,
      created_at_ms: this.environment.time.now_ms(),
    }
    const owners = owner === undefined ? this.owners : new Map(this.owners).set(id, owner)
    this.commit(
      [...this.sessions, session],
      owners,
      this.pending,
      { ...this.allocation, serial },
      this.terms,
      this.rosters,
      project === null ? this.filed : projects_moved(this.filed, id, project),
    )
    assert(this.find(id) === session, 'a created board is listed')
    assert((project_of(this.filed, id)?.id ?? null) === project, 'filed where it was asked')
    assert(this.sessions.length <= board_sessions_count_max, 'sessions are bounded')
    return { kind: 'created', session }
  }

  // A person's rename always applies, whoever named the board before.
  rename(id: string, name: string, namer: BoardNamer = 'person'): RenameResult {
    assert(board_name_clean(name, board_name_length_max) === name, 'a new name is clean')
    const previous = this.find(id)

    if (previous === null) return { kind: 'not_found' }

    const session: BoardSession = { ...previous, name, named_by: namer }
    this.commit(this.sessions.map((candidate) => (candidate.id === id ? session : candidate)))
    assert(this.find(id)?.name === name, 'the new name is listed')
    return { kind: 'renamed', session }
  }

  projects(): readonly BoardProject[] {
    assert(this.filed.length <= board_projects_count_max, 'projects are bounded')
    assert(projects_consistent(this.filed, this.ids()), 'every filed board is listed once')
    return this.filed
  }

  project_find(id: string): BoardProject | null {
    assert(id.length > 0, 'an id is not empty')
    return this.filed.find((project) => project.id === id) ?? null
  }

  // Makes a project at the top, or in `parent`, first among the projects there: the newest is
  // where the list of boards names it, as the newest board is first among the boards.
  project_create(name: string, parent: string | null = null): ProjectResult {
    assert(board_name_clean(name, board_name_length_max) === name, 'a project name is clean')
    assert(parent === null || project_id_pattern.test(parent), 'a parent is a project or none')

    if (parent !== null && this.project_find(parent) === null) return { kind: 'not_found' }

    if (parent !== null && project_path(this.filed, parent).length >= project_depth_max) {
      return { kind: 'too_deep' }
    }

    if (this.filed.length === board_projects_count_max) return { kind: 'full' }

    const id = this.project_id_unused()
    const project: BoardProject = {
      id,
      name,
      created_at_ms: this.environment.time.now_ms(),
      ...(parent === null ? {} : { parent }),
      boards: [],
    }
    assert(project.boards.length === 0, 'a new project is empty')
    this.commit_projects([project, ...this.filed])
    assert(this.project_find(id) === project, 'a created project is listed')
    assert(this.filed.length <= board_projects_count_max, 'projects are bounded')
    return { kind: 'project', project }
  }

  project_rename(id: string, name: string): ProjectResult {
    assert(board_name_clean(name, board_name_length_max) === name, 'a project name is clean')
    const previous = this.project_find(id)

    if (previous === null) return { kind: 'not_found' }

    const project: BoardProject = { ...previous, name }
    assert(project.boards === previous.boards, 'a rename files nothing')
    this.project_replace(project)
    assert(this.project_find(id)?.name === name, 'the new name is listed')
    return { kind: 'project', project }
  }

  // The order a person gave the boards in no project. See `boards_loose`.
  loose_order(): readonly string[] {
    assert(arranged_consistent(this.arranged, this.filed, this.ids()), 'only loose boards')
    return this.arranged
  }

  // Lists the boards of one project, or of none when `id` is null, in the order given.
  // `boards` names what the caller saw: a list that has gained or lost a board since is not
  // rearranged on old news.
  board_order(id: string | null, boards: readonly string[]): 'ordered' | 'not_found' | 'stale' {
    assert(boards.every((board) => board_id_pattern.test(board)), 'ordered boards have ids')
    const previous = id === null ? null : this.project_find(id)

    if (id !== null && previous === null) return 'not_found'

    const filed = new Set(this.filed.flatMap((project) => project.boards))
    const loose = this.sessions.map((session) => session.id).filter((board) => !filed.has(board))

    if (!boards_rearranged(previous?.boards ?? loose, boards)) return 'stale'

    if (previous === null) this.commit_projects(this.filed, boards)
    else this.project_replace({ ...previous, boards })

    assert(id === null || this.project_find(id)?.boards === boards, 'the order is recorded')
    assert(id !== null || this.arranged === boards, 'the loose order is recorded')
    return 'ordered'
  }

  // Files a project in `to`, or at the top when `to` is null, with all it holds. `from` is where
  // the caller saw it. A project never goes inside itself, nor deeper than the bound. Given an
  // `index`, it goes at that place among the projects there, counted without it, which also
  // rearranges the projects of one place; without one it keeps its place in the order kept.
  project_move(
    id: string,
    to: string | null,
    from: string | null,
    index?: number,
  ): ProjectMoveResult {
    assert(project_id_pattern.test(id), 'a moved project has a valid id')
    assert(to === null || project_id_pattern.test(to), 'a destination is a project or none')
    assert(index === undefined || (Number.isInteger(index) && index >= 0), 'a place is counted')
    const previous = this.project_find(id)

    if (previous === null || (to !== null && this.project_find(to) === null)) {
      return { kind: 'not_found' }
    }

    if ((previous.parent ?? null) !== from) return { kind: 'stale' }

    if (to !== null && projects_within(this.filed, id).has(to)) return { kind: 'inside' }

    const above = to === null ? 0 : project_path(this.filed, to).length

    if (above + project_height(this.filed, id) > project_depth_max) return { kind: 'too_deep' }

    const move = placement(from, to, index)
    if (move.kind === 'place') {
      const there = projects_in(this.filed, to).filter((project) => project.id !== id)

      if (move.index > there.length) return { kind: 'stale' }

      this.commit_projects(project_placed_at(this.filed, id, to, move.index))
    } else if (move.kind === 'file') {
      this.project_replace(project_placed(previous, to ?? undefined))
    }

    assert((this.project_find(id)?.parent ?? null) === to, 'the project is where it was sent')
    return { kind: 'project', project: this.project_find(id)! }
  }

  // Hands what the project holds, its boards and its projects, to the project it is in, or sets
  // them at the top and loose when it is at the top. No project operation deletes a board.
  // `name` is the name the caller saw: a project renamed since is not the one they meant.
  project_remove(id: string, name: string): 'removed' | 'not_found' | 'stale' {
    assert(project_id_pattern.test(id), 'a removed project has a valid id')
    assert(typeof name === 'string', 'deleting a project names it')
    const previous = this.project_find(id)

    if (previous === null) return 'not_found'

    if (previous.name !== name) return 'stale'

    const boards_before = this.sessions.length
    this.commit_projects(projects_removed(this.filed, id))
    assert(this.project_find(id) === null, 'a deleted project is not listed')
    assert(this.sessions.length === boards_before, 'deleting a project deletes no board')
    return 'removed'
  }

  // Files a board in `to`, or in no project when `to` is null. `from` is where the caller saw
  // it: a board that has moved since is not moved again on old news. Given an `index`, it goes
  // at that place among the boards there, counted without it, as a page lists them; without
  // one it goes at the top of a project.
  board_move(session: string, to: string | null, from: string | null, index?: number): MoveResult {
    assert(board_id_pattern.test(session), 'a moved board has a valid id')
    assert(to === null || project_id_pattern.test(to), 'a destination is a project or none')
    assert(from === null || project_id_pattern.test(from), 'an origin is a project or none')
    assert(index === undefined || (Number.isInteger(index) && index >= 0), 'a place is counted')
    if (this.find(session) === null) return { kind: 'not_found' }

    if (to !== null && this.project_find(to) === null) return { kind: 'not_found' }

    // The first board is only ever rearranged among the boards in no project.
    if (session === board_default_id && (to !== null || index === undefined)) {
      return { kind: 'home' }
    }

    const current = project_of(this.filed, session)

    if ((current?.id ?? null) !== from) return { kind: 'stale' }

    const move = placement(from, to, index)
    if (move.kind === 'place') {
      const loose = boards_loose(this.filed, this.sessions, this.arranged).map((one) => one.id)
      const there = to === null ? loose : this.project_find(to)!.boards

      if (move.index > there.filter((board) => board !== session).length) return { kind: 'stale' }

      const placed = board_placed({ projects: this.filed, loose }, session, to, move.index)
      this.commit_projects(placed.projects, placed.loose)
    } else if (move.kind === 'file') {
      this.commit_projects(projects_moved(this.filed, session, to))
    }

    const project = to === null ? null : this.project_find(to)
    assert(project_of(this.filed, session) === project, 'the board is filed where it was sent')
    return { kind: 'moved', project }
  }

  private project_replace(project: BoardProject): void {
    assert(this.project_find(project.id) !== null, 'only a listed project is replaced')
    const count = this.filed.length
    this.commit_projects(this.filed.map((other) => (other.id === project.id ? project : other)))
    assert(this.filed.length === count, 'replacing a project adds and removes none')
  }

  private project_id_unused(): string {
    for (let attempt = 0; attempt < board_projects_count_max + 1; attempt += 1) {
      const id = this.environment.id_create()
      assert(project_id_pattern.test(id), 'a generated id is sixteen hex digits')

      if (this.project_find(id) === null) return id
    }

    throw new StorageError('No unused project id could be made.')
  }

  private ids(): Set<string> {
    const ids = new Set(this.sessions.map((session) => session.id))
    assert(ids.size === this.sessions.length, 'every listed board is distinct')
    return ids
  }

  private commit_projects(projects: readonly BoardProject[], arranged = this.arranged): void {
    assert(projects.length <= board_projects_count_max, 'projects are bounded')
    assert(projects_consistent(projects, this.ids()), 'every filed board is listed once')
    this.commit(
      this.sessions,
      this.owners,
      this.pending,
      this.allocation,
      this.terms,
      this.rosters,
      projects,
      arranged,
    )
  }

  remove(id: string): 'removed' | 'not_found' {

    // Retry the previous cleanup before recording another. One durable slot bounds recovery.
    const retry = this.pending === id

    if (!retry && this.find(id) === null) return 'not_found'

    this.cleanup()

    if (retry) return 'removed'

    const removed = this.members(id)
    const owners = new Map(this.owners)
    owners.delete(id)
    this.commit(
      this.sessions.filter((session) => session.id !== id),
      owners,
      id,
    )
    const board = this.boards.get(id)

    for (const member of removed) {
      this.detach(id, member.id)
      this.gone(id, member.id)
    }

    this.reconcile_needed.delete(id)
    this.listener_activity.delete(id)
    this.boards.delete(id)
    this.used_ms.delete(id)
    this.answers_elapsed_ms.delete(id)
    this.summary_forget(id)
    board?.destroy()
    this.removed_cb?.(id)
    this.cleanup()
    assert(this.find(id) === null, 'a deleted board cannot reopen')
    assert(this.owner(id) === null, 'a deleted link no longer authorizes anything')
    return 'removed'
  }

  private cleanup(): void {
    const retired = this.pending
    if (retired === null) return

    assert(this.find(retired) === null, 'cleanup only touches a retired board')
    assert(!this.owners.has(retired), 'cleanup cannot affect a live binding')
    assert(!this.boards.has(retired), 'no socket or timer can write during cleanup')
    // The pending slot covers each file, including a restart between renames.
    this.follow.prune(retired)
    this.todos.prune_board(retired)
    this.stream.forget(retired)
    gif_words.forget(retired)
    this.workflows_board_gone(retired)
    this.environment.disk_remove(retired)
    assert(this.pending === retired, 'cleanup only clears the deletion it began with')
    this.commit(this.sessions, this.owners, null)
    assert(this.pending === null, 'the retirement has been cleared')
  }

  // The open board for this id, opening it if it is listed and there is room.
  board(id: string): BoardLookup {
    assert(id.length > 0, 'an id is not empty')
    const open = this.boards.get(id)

    if (open !== undefined) {
      this.boards.delete(id)
      this.boards.set(id, open)
      this.used_ms.set(id, this.clock().elapsed_ms())
      assert(open.session === id, 'a cached lookup cannot cross a board boundary')
      this.reconcile(open)
      return { kind: 'board', board: open }
    }

    if (this.find(id) === null) return { kind: 'not_found' }

    assert(this.boards.size < this.sessions.length, 'a listed board not yet open has a place')
    let board: Board

    try {
      if (!this.environment.disk_exists(id)) throw new StorageError(`Missing board ${id}.`)

      const disk = this.environment.disk_board(id)
      const cut = this.terms.get(id)?.cut
      board = Board.open(
        {
          time: this.environment.time,
          disk,
          session: id,
          answers_elapsed: this.answers_elapsed_ms,
        },
        cut,
      )
    } catch (error) {
      if (!(error instanceof StorageError)) throw error

      return { kind: 'damaged', message: error.message }
    }

    this.seed_answers(id, board.events.chat().events)
    this.boards.set(id, board)
    this.used_ms.set(id, this.clock().elapsed_ms())
    this.summary_forget(id)
    this.board_observed(id, board)

    if (this.rosters.has(id)) this.reconcile_needed.add(id)

    this.reconcile(board)
    assert(board.session === id, 'the opened board is the one asked for')
    assert(this.boards.size <= this.sessions.length, 'every open board is a listed one')
    return { kind: 'board', board }
  }

  // What Home shows of a board: read from it while it is open, and as it was when it closed
  // after. Null for one not read since the start, which `summary_read` reads.
  summary(id: string): BoardSummary | null {
    const session = this.find(id)
    assert(session !== null, 'only a listed board is summed up')
    const board = this.boards.get(id)

    if (board === undefined) {
      this.summaries_load()
      return this.summaries.get(id) ?? null
    }

    assert(!this.summaries.has(id), 'an open board is read, never remembered')
    return board_summary(board, session, this.members(id), this.now_ms())
  }

  // Reads a closed board for Home: opens it, keeps what Home shows of it, and closes it again
  // at once, so that Home keeps no board open. One that something began to use stays open.
  summary_read(id: string): BoardSummary | null {
    assert(!this.boards.has(id), 'only a closed board is read to be closed again')
    const lookup = this.board(id)

    if (lookup.kind !== 'board') return null

    const summary = this.summary(id)
    assert(summary !== null, 'an open board is summed up')

    if (this.residency(id, lookup.board) === 'candidate') this.board_close(id, lookup.board)

    return summary
  }

  // Closes each board nobody has used for `board_idle_close_ms`, saved as an orderly stop saves
  // it, with what Home shows of it kept. A board in use stays open: a page or a stage connected,
  // a picture or a render waited for, an edit being written, or an agent listening, which reads
  // it as it works. The first board stays open: it is read from the data directory itself.
  // Returns why any board that should have closed could not, which stays open to be tried again.
  boards_close_idle(): string[] {
    const now_ms = this.clock().elapsed_ms()
    const failures: string[] = []

    for (const [id, board] of [...this.boards]) {
      const residency = this.residency(id, board)
      if (residency === 'home') continue

      if (residency === 'in_use') this.used_ms.set(id, now_ms)

      const used_ms = this.used_ms.get(id)
      assert(used_ms !== undefined && used_ms <= now_ms, 'an open board was used at a time')

      if (now_ms - used_ms < board_idle_close_ms) continue

      try {
        this.board_close(id, board)
      } catch (error) {
        if (error instanceof AssertionError) throw error

        this.used_ms.set(id, now_ms)
        failures.push(`Board ${id} stays open: ${String(error)}`)
      }
    }

    assert(failures.length <= this.boards.size, 'a board that failed to close is open')
    assert(this.boards.size + this.summaries.size <= this.sessions.length, 'each board once')
    return failures
  }

  // Whether nothing uses an open board: no page, stage, waiter or writer, and no agent listening.
  private residency(id: string, board: Board): 'home' | 'in_use' | 'candidate' {
    if (id === board_default_id) return 'home'
    assert(this.boards.get(id) === board, 'only an open board is asked whether it is used')
    const prefix = `${id}:`
    const listened = [...this.listeners.keys()].some((lane) => lane.startsWith(prefix))
    assert(this.listeners.size <= board_sessions_count_max, 'listeners are bounded')
    return board.idle() && !listened ? 'candidate' : 'in_use'
  }

  // Saves a board and lets it go, keeping what Home shows of it. A save that fails throws
  // before anything is let go: the board is then still open, and whole.
  private board_close(id: string, board: Board): void {
    assert(this.residency(id, board) === 'candidate', 'only a board nothing uses is closed')
    const session = this.find(id)
    assert(session !== null, 'an open board is listed')
    const summary = board_summary(board, session, this.members(id), this.now_ms())
    board.close()
    this.boards.delete(id)
    this.used_ms.delete(id)
    this.summaries_load()
    this.summaries.set(id, summary)
    this.summaries_save()
    assert(this.board_open(id) === null, 'a closed board is out of memory')
  }

  // The summaries kept on the disk, read once: each of a board listed and closed, and none
  // in place of one already in memory, which is newer.
  private summaries_load(): void {
    if (this.summaries_loaded) return

    assert(this.summaries.size <= this.sessions.length, 'one summary a listed board at most')
    this.summaries_loaded = true

    for (const [id, summary] of summaries_read(this.environment.disk)) {
      if (this.find(id) === null || this.boards.has(id) || this.summaries.has(id)) continue

      this.summaries.set(id, summary)
    }

    assert(this.boards.size + this.summaries.size <= this.sessions.length, 'each board once')
  }

  // Home keeps what it has in memory when the disk refuses: the file is only a cache, and a
  // board it no longer holds is read again after a restart, as before it was kept.
  private summaries_save(): void {
    assert(this.summaries_loaded, 'the kept summaries are read before they are written')
    assert(!this.summaries.has(board_default_id), 'the first board is never closed')

    try {
      summaries_write(this.environment.disk, this.summaries)
    } catch (error) {
      if (error instanceof AssertionError) throw error
    }
  }

  // A board that opens, or goes, is no longer told of as it was: out of memory, and off the
  // disk at once, so that no stop leaves it there to be told again.
  private summary_forget(id: string): void {
    assert(id.length > 0, 'a board is named to be forgotten')
    this.summaries_load()

    if (this.summaries.delete(id)) this.summaries_save()

    assert(!this.summaries.has(id), 'a board forgotten is not told of as it was')
  }

  // Only a board already in memory: a message for a closed board has nowhere to go. Nothing that
  // sends one is there: a board with a page, a stage or a render waited for is never closed.
  board_open(id: string): Board | null {
    assert(id.length > 0, 'an id is not empty')
    const board = this.boards.get(id) ?? null
    assert(board === null || board.session === id, 'an open board is filed under its own id')
    return board
  }

  // The board's event journal without opening its full room (which saves a restart clock and
  // holds SQLite open). Null when the board is gone or its journal is damaged.
  events_read(id: string): BoardEvents | null {
    assert(board_id_pattern.test(id), 'a journal read names one board')
    const open = this.boards.get(id)
    assert(open === undefined || open.session === id, 'an open board is filed under its own id')

    if (open !== undefined) {
      this.seed_answers(id, open.events.chat().events)
      return open.events
    }

    if (this.find(id) === null) return null

    if (id !== board_default_id && !this.environment.disk_exists(id)) return null

    try {
      const disk = id === board_default_id ? this.environment.disk : this.environment.disk_board(id)
      const journal = BoardEvents.read(disk, this.terms.get(id)?.cut)
      this.seed_answers(id, journal.chat().events)
      return journal
    } catch (error) {
      if (error instanceof StorageError) return null

      throw error
    }
  }

  open_count(): number {
    assert(this.boards.size <= board_sessions_count_max, 'open boards are bounded')
    assert(this.boards.size <= this.sessions.length, 'only listed rooms are open')
    return this.boards.size
  }

  // The terms the hosts of boards hold now, each by the revision it was attached at, which names
  // its private binding (server_run.ts). Any other binding is of a host that has left its board,
  // given it up to another host, or lost it with the board.
  bindings_live(): Set<string> {
    const live = new Set<string>()

    for (const id of this.owners.keys()) {
      const epoch = this.terms.get(id)?.epoch

      if (epoch !== undefined) live.add(epoch)
    }

    assert(live.size <= this.owners.size, 'a binding is held by a host of a board')
    assert([...live].every((epoch) => credential_pattern.test(epoch)), 'a binding names a term')
    return live
  }

  // An orderly stop: every open board is saved.
  close(): void {
    assert(this.boards.size <= this.sessions.length, 'only listed rooms need closing')
    this.workflows_held?.close()
    this.starts_held?.close()
    for (const grant of this.agent_grants.values()) this.detach(grant.board!, grant.id)
    this.summaries_load()
    const closing = [...this.boards].filter(([id]) => id !== board_default_id)
    const told = closing.map(([id, board]) => {
      const session = this.find(id)
      assert(session !== null, 'an open board is listed')
      return [id, board_summary(board, session, this.members(id), this.now_ms())] as const
    })

    for (const board of this.boards.values()) board.close()

    // Every board saved: what Home shows of each is kept with it, for the next start.
    const kept = new Map([...this.summaries, ...told])
    try {
      summaries_write(this.environment.disk, kept)
    } catch (error) {
      if (error instanceof AssertionError) throw error
    }

    this.boards.clear()
    this.used_ms.clear()
    this.summaries.clear()
    assert(this.boards.size === 0, 'every board was closed')
  }

  destroy(): void {
    this.workflows_held?.close()
    this.starts_held?.close()
    for (const grant of this.agent_grants.values()) this.detach(grant.board!, grant.id)

    for (const board of this.boards.values()) board.destroy()

    this.boards.clear()
    this.used_ms.clear()
    this.summaries.clear()
    assert(this.boards.size === 0, 'every board was destroyed')
  }

  private id_unused(): { kind: 'unused'; id: string; serial: number } | { kind: 'exhausted' } {

    // Even a repeated random value after restart cannot revive a bookmark or credential.
    // Pre-upgrade random ids (at most one registry full) remain reserved independently.
    for (let step = 1; step <= board_sessions_count_max; step += 1) {
      const serial = this.allocation.serial + step

      if (serial > allocation_max) break

      const prefix = this.environment.id_create().slice(0, 10)
      const id = prefix + serial.toString(16).padStart(6, '0')
      assert(board_id_pattern.test(id), 'a generated id is sixteen hex digits')

      if (this.allocation.legacy.includes(id) || this.environment.disk_exists(id)) continue

      assert(this.find(id) === null, 'a new allocation has never been listed')
      return { kind: 'unused', id, serial }
    }

    return { kind: 'exhausted' }
  }

  // Write first, then swap. Only a provably uncommitted write is recoverable in-process.
  private commit(
    sessions: readonly BoardSession[],
    owners = this.owners,
    pending = this.pending,
    allocation = this.allocation,
    terms = this.terms,
    rosters = this.rosters,
    projects = this.filed,
    arranged = this.arranged,
  ): void {
    assert(sessions.length <= board_sessions_count_max, 'sessions are bounded')
    const ids = new Set(sessions.map((session) => session.id))
    projects = projects_listed(projects, ids)
    arranged = arranged_loose(arranged, projects, ids)
    assert(ids.size === sessions.length, 'a room must not have two registry entries')
    assert([...owners.keys()].every((id) => ids.has(id)), 'all credentials name listed rooms')
    assert(!owners.has(board_default_id), 'private links never claim the personal board')
    assert(sessions.findIndex((s) => s.id === board_default_id) <= 0, 'the home room stays first')
    assert(allocation.serial >= this.allocation.serial, 'issued board identities never roll back')

    if (pending !== null) {
      assert(!owners.has(pending), 'a retired board has no owner')
      assert(!sessions.some((board) => board.id === pending), 'a retired board is not listed')
    }

    terms = without_deleted(terms, pending)
    rosters = without_deleted(rosters, pending)

    assert([...rosters.keys()].every((id) => ids.has(id)), 'membership cannot outlive a board')
    assert(!rosters.has(board_default_id), 'the personal board has no member authority')
    const next = registry_encode({
      rosters,
      terms,
      sessions,
      owners,
      allocation,
      pending,
      generation: this.generation,
      projects,
      arranged,
    })

    try {
      this.environment.disk.write_atomic(file_name, next)
    } catch (error) {
      if (error instanceof AssertionError) throw error

      // An I/O failure after rename is ambiguous. Never let a later commit overwrite a
      // deletion using pre-deletion memory. Restart from the actual durable state instead.
      assert(this.saved_matches(this.saved), 'failed registry commit left the old file intact')
      throw error
    }

    assert(this.saved_matches(next), 'the complete new registry is durable before it is served')

    // A rename and its reversal may restore identical bytes. Recovery still needs a fresh look.
    this.registry_writes++
    assert(Number.isSafeInteger(this.registry_writes), 'the recovery inspection fence never wraps')
    this.rosters = rosters
    this.terms = terms
    this.filed = projects
    this.arranged = arranged
    this.saved = next
    this.sessions = sessions
    this.owners = owners
    this.allocation = allocation
    this.pending = pending
    this.news.ring()
  }

  private saved_matches(expected: Uint8Array | null): boolean {
    try {
      const actual = this.environment.disk.read(file_name)

      if (actual === null || expected === null) return actual === expected

      return Buffer.compare(actual, expected) === 0
    } catch (error) {
      if (error instanceof AssertionError) throw error

      return false
    }
  }
}

// A fenced registry requires its root marker on every subsequent start.
export type RegistryState = {
  readonly rosters?: Rosters
  readonly terms?: Terms
  readonly generation?: string | null
  readonly sessions: readonly BoardSession[]
  readonly owners: ReadonlyMap<string, string>
  readonly allocation: Allocation
  readonly pending: string | null
  readonly projects?: readonly BoardProject[]

  // The boards in no project, in the order a person gave them.
  readonly arranged?: readonly string[]
}

// The projects with `session` filed at the top of `to`, or in none.
function projects_moved(
  projects: readonly BoardProject[],
  session: string,
  to: string | null,
): BoardProject[] {
  assert(board_id_pattern.test(session), 'a moved board has a valid id')
  assert(session !== board_default_id, 'the first board is never filed')
  assert(to === null || projects.some((project) => project.id === to), 'a listed destination')
  return projects.map((project) => {
    const boards = project.boards.filter((board) => board !== session)
    return { ...project, boards: project.id === to ? [session, ...boards] : boards }
  })
}

// The loose order without the boards it can no longer name: one deleted, or filed since.
function arranged_loose(
  arranged: readonly string[],
  projects: readonly BoardProject[],
  ids: ReadonlySet<string>,
): readonly string[] {
  const filed = new Set(projects.flatMap((project) => project.boards))
  const loose = arranged.every((id) => ids.has(id) && !filed.has(id))
    ? arranged
    : arranged.filter((id) => ids.has(id) && !filed.has(id))
  assert(loose.length <= arranged.length, 'pruning an order adds no board')
  assert(arranged_consistent(loose, projects, ids), 'the order names loose boards only')
  return loose
}

// The projects without the boards that are no longer listed: a deleted board leaves its
// project in the same write that unlists it.
function projects_listed(
  projects: readonly BoardProject[],
  ids: ReadonlySet<string>,
): readonly BoardProject[] {
  const listed = projects.every((project) => project.boards.every((board) => ids.has(board)))
    ? projects
    : projects.map((project) => ({
        ...project,
        boards: project.boards.filter((board) => ids.has(board)),
      }))
  assert(listed.length === projects.length, 'unlisting a board removes no project')
  assert(projects_consistent(listed, ids), 'every filed board is listed once')
  return listed
}

export function registry_encode(state: RegistryState): Uint8Array {
  assert(state.sessions.length <= board_sessions_count_max, 'sessions are bounded')
  assert(state.owners.size <= state.sessions.length, 'only listed boards can be owned')
  const format = state.generation ? native_format : registry_format
  const interrupted = [...(state.terms?.values() ?? [])].some((term) => term.cut)
  const base = state.rosters?.size
    ? members_format
    : interrupted
      ? interrupted_format
      : state.terms?.size
        ? attached_format
        : format
  const projects = state.projects ?? []
  const arranged = state.arranged ?? []
  assert(projects.length <= board_projects_count_max, 'projects are bounded')
  assert(arranged.length <= state.sessions.length, 'an order names listed boards')
  const nested = projects.some((project) => project.parent !== undefined)
  const filing =
    projects.length + arranged.length === 0
      ? { format: base }
      : {
          format: nested ? nested_format : projects_format,
          base,
          projects,
          ...(arranged.length > 0 ? { arranged } : {}),
        }
  const json = {
    ...(state.rosters?.size ? { rosters: Object.fromEntries(state.rosters) } : {}),
    ...filing,
    ...(state.terms?.size ? { terms: Object.fromEntries(state.terms) } : {}),
    ...(state.generation ? { generation: state.generation } : {}),
    sessions: state.sessions,
    owners: Object.fromEntries(state.owners),
    allocation: state.allocation,
    pending: state.pending,
  }
  const payload = new TextEncoder().encode(JSON.stringify(json))
  return envelope_encode({ kind: 'registry', label, payload })
}

function session_default(): BoardSession {
  const session = { id: board_default_id, name: null, named_by: null, created_at_ms: 0 }
  assert(board_id_pattern.test(session.id), 'the default id is well formed')
  assert(session.name === null, 'the default board starts unnamed, as before sessions')
  return session
}

// The registry file is untrusted like any input. Damage stops the server, because starting
// without it would hide every board but the default one.
export function registry_read(bytes: Uint8Array): RegistryState {
  const decoded = envelope_decode(bytes, 'registry')

  if (!decoded.ok) throw new StorageError(`${file_name} is damaged: ${decoded.reason}`)

  let parsed: unknown

  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload))
  } catch {
    throw new StorageError(`${file_name} is damaged: it is not JSON`)
  }

  const { json, filed, kept, nested } = format_read(parsed as Record<string, unknown> | null)
  const known =
    json?.format === members_format ||
    json?.format === interrupted_format ||
    json?.format === attached_format ||
    json?.format === native_format ||
    json?.format === registry_format ||
    json?.format === permanent_home_format ||
    json?.format === legacy_format
  const list = known ? json.sessions : null

  if (!Array.isArray(list) || list.length > board_sessions_count_max) {
    throw new StorageError(`${file_name} is damaged: unknown format or session count`)
  }

  const sessions = list.map(session_read)
  const ids = new Set(sessions.map((session) => session.id))

  const interrupted = json?.format === interrupted_format
  const managed = json?.format === members_format
  const attached = managed || interrupted || json?.format === attached_format
  const native = json?.format === native_format || (attached && 'generation' in json!)
  const generation = generation_valid(json?.generation) ? json.generation : null

  if (native !== (generation !== null)) throw new StorageError('Invalid native registry.')

  const modern = attached || native || json?.format === registry_format
  const needs_original = !modern || ids.has(board_default_id)

  if (ids.size !== sessions.length || (needs_original && sessions[0]?.id !== board_default_id)) {
    throw new StorageError(`${file_name} is damaged: inconsistent board identities`)
  }

  assert(sessions.length <= board_sessions_count_max, 'a read registry is bounded')
  assert(ids.size === sessions.length, 'every listed board is distinct')
  assert(
    sessions.every((session) => board_id_pattern.test(session.id)),
    'read ids are valid',
  )
  const owners = owners_read(json?.owners, ids)
  const { pending, allocation } = lifecycle_read(json!, ids)
  const terms = terms_read(json!.terms, ids, attached, interrupted, managed)

  if (!managed && json!.rosters !== undefined) throw new StorageError('Unexpected membership data.')

  const saved_rosters = managed ? rosters_saved(json!.rosters, owners) : null
  const rosters = saved_rosters === null ? undefined : rosters_read(saved_rosters, ids, owners)
  const filing = filed ? filing_read(json!, sessions, kept, nested) : {}
  return { sessions, owners, pending, allocation, generation, terms, rosters, ...filing }
}

// Under the projects format, the rest of the file is read as the format `base` names. The
// older formats never carried projects: finding them there is damage, not data.
function format_read(outer: Record<string, unknown> | null) {
  const kept = outer?.format === kept_format
  const nested = outer?.format === nested_format
  const filed = kept || nested || outer?.format === projects_format
  const stray = outer?.projects !== undefined || outer?.base !== undefined

  if ((!filed && (stray || outer?.arranged !== undefined)) || (kept && 'arranged' in outer!)) {
    throw new StorageError(`${file_name} is damaged: unexpected project data`)
  }

  assert(!filed || outer !== null, 'a filed registry is an object')
  return { json: filed ? { ...outer, format: outer.base } : outer, filed, kept, nested }
}

// The projects and the loose order of a filed registry. One with neither is not filed.
function filing_read(
  json: Record<string, unknown>,
  sessions: readonly BoardSession[],
  kept: boolean,
  nested: boolean,
): { projects: BoardProject[]; arranged: string[] } {
  const { projects: input, arranged = [] } = json
  const ids = new Set(sessions.map((session) => session.id))

  if (!Array.isArray(input) || input.length > board_projects_count_max) {
    throw new StorageError(`${file_name} is damaged: unknown project count`)
  }

  const projects = input.map((value) => project_read(value, sessions, kept, nested))
  const ordered =
    Array.isArray(arranged) && arranged.every((id): id is string => typeof id === 'string')

  if (!projects_consistent(projects, ids) || projects.length + [arranged].flat().length === 0) {
    throw new StorageError(`${file_name} is damaged: inconsistent projects`)
  }

  if (!ordered || !arranged_consistent(arranged, projects, ids)) {
    throw new StorageError(`${file_name} is damaged: inconsistent board order`)
  }

  assert(projects.length <= board_projects_count_max, 'read projects are bounded')
  assert(arranged.length <= sessions.length, 'a read order names listed boards')
  return { projects, arranged }
}

// A project from the first format lists its boards as that format showed them: the kept one,
// then newest first.
// Only the nested format names a project's parent.
function project_read(
  value: unknown,
  sessions: readonly BoardSession[],
  old: boolean,
  nested: boolean,
): BoardProject {
  const json = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const { id, name, created_at_ms, boards, parent } = json
  const kept = old ? json.kept : null
  const placed = nested && 'parent' in json
  const keys = (old ? 5 : 4) + (placed ? 1 : 0)
  const saved = board_name_saved(name, board_name_length_max)
  const cleaned =
    saved === null
      ? null
      : (board_name_clean(saved.replace(/\p{Cs}/gu, ''), board_name_length_max) ?? '')
  const name_kept = cleaned === '' ? board_unnamed : cleaned
  const valid =
    typeof id === 'string' &&
    project_id_pattern.test(id) &&
    name_kept !== null &&
    typeof created_at_ms === 'number' &&
    Number.isFinite(created_at_ms) &&
    created_at_ms >= 0 &&
    Array.isArray(boards) &&
    boards.length <= board_sessions_count_max &&
    boards.every((board) => typeof board === 'string' && board_id_pattern.test(board)) &&
    (kept === null || (typeof kept === 'string' && boards.includes(kept))) &&
    (!placed || (typeof parent === 'string' && project_id_pattern.test(parent))) &&
    Object.keys(json).length === keys

  if (!valid) throw new StorageError(`${file_name} is damaged: a project is malformed`)

  assert(typeof id === 'string' && name_kept !== null, 'a valid project is named')
  assert(Array.isArray(boards), 'a valid project lists its boards')
  const listed: string[] = old ? boards_as_kept(boards, kept as string | null, sessions) : boards
  assert(listed.length === boards.length, 'a read project keeps every board')
  const at = placed ? { parent: parent as string } : {}
  return { id, name: name_kept, created_at_ms: created_at_ms as number, ...at, boards: listed }
}

// A project's boards as the first format showed them: the kept one, then newest first.
function boards_as_kept(
  boards: readonly string[],
  kept: string | null,
  sessions: readonly BoardSession[],
): string[] {
  assert(kept === null || boards.includes(kept), 'a project kept one of its own boards')
  const shown = sessions.map((session) => session.id).reverse()
  const rest = shown.filter((id) => id !== kept && boards.includes(id))
  const listed = kept === null ? rest : [kept, ...rest]
  assert(listed.length <= boards.length, 'only its own boards are listed')
  assert(new Set(listed).size === listed.length, 'each board is listed once')
  return listed
}

function terms_read(
  input: unknown,
  ids: Set<string>,
  attached: boolean,
  interrupted: boolean,
  managed: boolean,
): Terms {
  if ((!attached || managed) && input === undefined) return new Map()

  if (!attached || !input || typeof input !== 'object' || Array.isArray(input)) {
    throw new StorageError('Invalid board assignment history.')
  }

  const terms = new Map<string, Term>()

  for (const [id, value] of Object.entries(input)) {
    if (
      !ids.has(id) ||
      id === board_default_id ||
      typeof value?.pairing !== 'string' ||
      !owner_pattern.test(value.pairing) ||
      typeof value.epoch !== 'string' ||
      !credential_pattern.test(value.epoch)
    )
      throw new StorageError('Invalid board assignment.')

    const cut = value.cut

    if (
      cut !== undefined &&
      ((!interrupted && !managed) ||
        !cut ||
        !Number.isSafeInteger(cut.change) ||
        cut.change < 0 ||
        cut.change > handoff_change_max ||
        typeof cut.digest !== 'string' ||
        !credential_pattern.test(cut.digest))
    )
      throw new StorageError('Invalid event handoff.')

    terms.set(id, {
      pairing: value.pairing,
      epoch: value.epoch,
      ...(cut ? { cut: { change: cut.change, digest: cut.digest } } : {}),
    })
  }

  if (interrupted && ![...terms.values()].some((term) => term.cut)) {
    throw new StorageError('Missing handoff in the interrupted assignment history.')
  }

  assert(terms.size <= ids.size, 'assignment history is bounded by listed boards')
  return terms
}

function owners_read(input: unknown = {}, ids: Set<string>): Map<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new StorageError('Invalid whiteboard links.')
  }

  const owners = new Map<string, string>()
  const used = new Set<string>()

  for (const [id, owner] of Object.entries(input)) {
    if (
      !ids.has(id) ||
      id === board_default_id ||
      typeof owner !== 'string' ||
      !owner_pattern.test(owner) ||
      used.has(owner)
    ) {
      throw new StorageError('Invalid board owner.')
    }

    owners.set(id, owner)
    used.add(owner)
  }

  assert(owners.size <= ids.size, 'only listed boards have owners')
  assert(used.size === owners.size, 'each owner links to one board')
  return owners
}

function lifecycle_read(json: Record<string, unknown>, ids: Set<string>) {

  // v1 files predate deletion; their ids are the whole legacy set at migration.
  if (json.format === legacy_format) {
    const legacy = [...ids].filter((id) => id !== board_default_id)
    return { allocation: { serial: 0, legacy }, pending: null }
  }

  const pending = json.pending
  const valid_id = (id: unknown): id is string =>
    typeof id === 'string' && id !== board_default_id && board_id_pattern.test(id)

  const removable = [
    members_format,
    interrupted_format,
    attached_format,
    registry_format,
    native_format,
  ]
  const retiring_original = removable.includes(String(json.format)) && pending === board_default_id

  if (pending !== null && ((!valid_id(pending) && !retiring_original) || ids.has(pending))) {
    throw new StorageError('Invalid pending board cleanup.')
  }

  const { serial, legacy } = (json.allocation ?? {}) as Partial<Allocation>

  if (
    typeof serial !== 'number' ||
    !Number.isInteger(serial) ||
    serial < 0 ||
    serial > allocation_max ||
    !Array.isArray(legacy) ||
    legacy.length >= board_sessions_count_max ||
    !legacy.every(valid_id)
  ) {
    throw new StorageError('Invalid board allocation history.')
  }

  for (const id of [...ids, pending]) {
    if (!id || id === board_default_id || legacy.includes(id)) continue

    const issued = parseInt(id.slice(-6), 16)

    if (issued < 1 || issued > serial) throw new StorageError('Unissued board id.')
  }

  assert(legacy.length < board_sessions_count_max, 'allocation history is bounded')
  assert(typeof pending !== 'string' || !ids.has(pending), 'a board being removed is not listed')
  return { allocation: { serial, legacy }, pending }
}

function session_read(value: unknown): BoardSession {
  const json = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const { id, name, named_by, created_at_ms } = json
  const saved = board_name_saved(name, board_name_length_max)
  const cleaned =
    saved === null
      ? null
      : (board_name_clean(saved.replace(/\p{Cs}/gu, ''), board_name_length_max) ?? '')
  const name_kept = cleaned === null || cleaned === '' ? null : cleaned
  const name_valid =
    name === null
      ? named_by === null
      : cleaned !== null && board_namers.some((namer) => namer === named_by)
  const valid =
    typeof id === 'string' &&
    board_id_pattern.test(id) &&
    name_valid &&
    typeof created_at_ms === 'number' &&
    Number.isFinite(created_at_ms) &&
    created_at_ms >= 0 &&
    Object.keys(json).length === 4

  if (!valid) throw new StorageError(`${file_name} is damaged: a session is malformed`)

  assert(typeof id === 'string', 'a valid session has an id')
  assert(name_kept === null || typeof name_kept === 'string', 'a valid session has a name or none')
  return {
    id,
    name: name_kept,
    named_by: name_kept === null ? null : (named_by as BoardSession['named_by']),
    created_at_ms: created_at_ms as number,
  }
}
