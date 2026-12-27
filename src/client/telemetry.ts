// What the person presses, and where, told to their own Mac alone (shared/telemetry.ts) so an
// agent can find where the app is in their way. On for everyone, by the person's word
// (2026-12-16), and never behind a flag. A record names a control by what the code calls it: its
// accessible name before any colon, or a short word of a kind that only ever holds the app's
// own words. Nothing typed, said, drawn or written in a message is read: a field is named by its
// label alone, never its value, and the canvas is no control.
//
// Records wait in a bounded buffer, the oldest going first, and go every few seconds while the
// page is in sight, in batches the Mac bounds again. A page refused by the Mac stops telling it.

import { assert } from '../shared/assert'
import { board_page_parse } from '../shared/board_session'
import {
  device_kind,
  telemetry_batch_records_max,
  telemetry_body_bytes_max,
  telemetry_path,
  telemetry_record_parse,
  telemetry_word,
  type TelemetryDevice,
  type TelemetryRecord,
} from '../shared/telemetry'
import { place_named } from './home_place'
import { page_write, reply_unused } from './page_generation'

export const telemetry_buffer_records_max = 500
const send_every_ms = 5000

// Under the time a journey counts a request as holding a connection (tests/guards.ts).
const send_wait_ms = 500
const rest_ms_max = 120_000
const screen_look_ms = 2000
const screen_after_tap_ms = 400
const name_words_max = 6

export { device_kind }

// What a control says of itself, read from the page, so naming it can be checked apart from one.
export type ControlFacts = {
  readonly tap: string | null
  readonly aria: string | null
  readonly title: string | null
  readonly placeholder: string | null
  readonly text: string
  readonly kind: string | null
  readonly role: string | null
  readonly tag: string
  readonly classes: string
}

// The kinds of button whose words are always the app's own: a name or a title is never one.
const kinds_worded = new Set([
  'main', 'firm', 'action', 'quiet', 'danger', 'pill', 'pill-quiet', 'stop', 'stop-edged',
  'play-edged', 'day', 'date', 'word',
])
const roles_worded = new Set(['tab', 'menuitem', 'radio', 'option', 'switch'])
const kinds_own_words = new Set([
  'main', 'firm', 'action', 'quiet', 'danger', 'pill', 'pill-quiet',
])
const known_names = new Set([
  '# file', 'A question for you', 'Active', 'Activity bars', 'Add a picture', 'Add an agent',
  'Add attachment', 'Agent', 'Agent comment #', 'Agent is working here', 'agent-add',
  'agent-start', 'Agents', 'All boards', 'Answer', 'Apply move', 'Applying', 'ask', 'Ask',
  'Ask an agent', 'Ask to join', 'At the door', 'At work', 'Attach', 'Attachment', 'Back',
  'Before it acts', 'Board name', 'Board prompt', 'Boards', 'Cancel', 'Canvas', 'Canvas views',
  'Carry on', 'Carry on talking', 'Carry this chat on', 'Chat', 'Chat height', 'Chat width',
  'Chats', 'Checked', 'Chosen', 'Clear', 'Clear search', 'Close', 'Close pages',
  'Close the list of boards', 'Code', 'completed', 'Copied', 'Copy code', 'Copy link',
  'Crop an area', 'Crop rectangle', 'Days', 'Delete', 'Delete folder', 'Delete page',
  'Delete project', 'Deny', 'Devices', 'Discard', 'Discard recording', 'Dismiss', 'Done',
  'Download', 'Download file', 'Drawing tools', 'Due date', 'Earlier', 'Earlier chats', 'Edit',
  'Editable, as drawn', 'Empty', 'End', 'End the room', 'End the room?', 'Eraser',
  'Every few hours', 'Exact time', 'Fallback model', 'file', 'Files', 'files',
  'Find a chat or board', 'Finding the board', 'First day', 'Fit drawing', 'Folder name',
  'For an agent', 'Friday', 'Go to newest message', 'Guest invite QR code',
  'Guests asking agents', 'Here now', 'Home', 'Import file', 'In the room', 'Inspect attachment',
  'Interact', 'Investigate', 'Invite', 'Jump', 'Jump (⌘K)', 'Jump to a board or chat', 'Keep',
  'Keep as sent', 'Keep on', 'Keep the list open', 'Keep voice messages', 'Key', 'Lasso',
  'Last day', 'Last visited', 'Let in', 'Load the newest Yink', 'Make a new code', 'Manage',
  'Memory', 'Menu', 'Message to agent', 'Message to people', 'Messages', 'model', 'Model',
  'Monday', 'Mute', 'Name', 'Name of page #', 'Name this board', 'Name this project', 'New',
  'New answer, go to newest message', 'New board', 'New folder', 'New page', 'New project',
  'Next', 'Next place', 'Next week', 'No', 'No end', 'No workflows yet', 'Nothing to do',
  'Offline', 'On a date', 'On this board', 'Open in chat', 'Open on a phone or tablet',
  'Other boards', 'Overview', 'Page #', 'Page name', 'Pages', 'Pages or files', 'Pair a device',
  'Panel width', 'Paste picture', 'Pause', 'Pause talking', 'Pen',
  'Pen. Hold to talk while sketching', 'People', 'People messages', 'Persistent',
  'Picture or video to attach', 'Pictures', 'Place before', 'Places in the answer', 'Play',
  'Project name', 'Prompt', 'Questions for you', 'Recent boards', 'Recent runs', 'Redo',
  'Redraw', 'Reload', 'Reload board', 'Remove', 'Remove attachment', 'Remove picture',
  'Remove video', 'Remove voice message', 'Rename', 'Reopen', 'Resolve comment', 'Retry', 'Run',
  'Said', 'Saturday', 'Save', 'Select shapes', 'Send', 'Send again', 'Send answers', 'Send on',
  'Send recording', 'Send to', 'Send video again', 'Sent', 'Set on the computer', 'Set times',
  'Settings', 'Settings, an update is out', 'Show all', 'Show on canvas', 'Show on the board',
  'Show on the canvas', 'Skip', 'Start a chat on', 'Start an agent', 'Starts in', 'Stop',
  'Stop recording', 'Stop talking', 'Stops', 'Suggested', 'Sunday', 'System prompt',
  'The room has closed', 'Thinking', 'This computer', 'This invite has run out', 'Thursday',
  'Time', 'Times', 'To do', 'Today', 'todo', 'Tomorrow', 'Tuesday', 'Undo', 'Undo log',
  'Undo log lines', 'Up to #', 'Up to all boards', 'Version', 'Video', 'View',
  'Views of this drawing', 'Voice heard by', 'Voice message', 'Waiting for you',
  'Waiting to be sent', 'Wednesday', 'Week after', 'Week before',
  'What agents and guests call you', 'What every agent should know',
  'What this board\'s agents should know', 'What you are saying', 'when', 'When',
  'When it’s done', 'Words by their drawings', 'Work log', 'workflow', 'workflow-chat',
  'Workflows', 'Yes', 'Yes to all', 'Your name',
])

// A name as kept: before any colon, which is where a label goes on to quote the person's words
// ("Done: <title>"), its numbers as #, and a few words at most.
export function control_name(said: string): string {
  const before = said.split(/:\s/)[0] ?? ''
  const short = before.replace(/\d+/g, '#').split(/\s+/).filter(Boolean).slice(0, name_words_max)
  return telemetry_word(short.join(' '))
}

export function control_named(facts: ControlFacts): { name: string; kind: string; comp: string } {
  const kind = facts.kind ?? facts.role ?? facts.tag
  const worded = (facts.kind !== null && kinds_worded.has(facts.kind)) ||
    (facts.role !== null && roles_worded.has(facts.role))
  const text = worded && facts.text.split(/\s+/).filter(Boolean).length <= 4 ? facts.text : ''
  const own_words = facts.kind !== null && kinds_own_words.has(facts.kind)
  const named_text = text !== '' && known_names.has(control_name(text)) ? text : ''
  const label = [facts.aria, facts.title, facts.placeholder]
    .find((one) => one !== null && known_names.has(control_name(one))) ?? null
  const said = facts.tap ?? (own_words ? named_text || label || '' : label ?? named_text)
  const comp = facts.classes.split(/\s+/).find((one) => one !== '' && one !== 'button') ?? ''
  return { name: control_name(said), kind: telemetry_word(kind), comp: telemetry_word(comp) }
}

// The records waiting to go, the oldest dropped past the cap and counted.
export class TelemetryBuffer {
  records: TelemetryRecord[] = []
  dropped = 0

  constructor(readonly records_max: number = telemetry_buffer_records_max) {
    assert(records_max > 0, 'a buffer holds something')
  }

  push(record: TelemetryRecord): void {
    this.records.push(record)
    this.trim()
  }

  // The next batch, the oldest first, within a batch's records and bytes; taken out of the buffer.
  take(): { records: TelemetryRecord[]; dropped: number; body: string } | null {
    if (this.records.length === 0 && this.dropped === 0) return null

    const records: TelemetryRecord[] = []
    let bytes = 64

    for (const record of this.records.slice(0, telemetry_batch_records_max)) {
      bytes += new TextEncoder().encode(JSON.stringify(record)).byteLength + 1

      if (bytes > telemetry_body_bytes_max) break

      records.push(record)
    }

    this.records = this.records.slice(records.length)
    const body = JSON.stringify({ records, dropped: this.dropped })
    assert(new TextEncoder().encode(body).byteLength <= telemetry_body_bytes_max, 'a batch fits')
    return { records, dropped: this.dropped, body }
  }

  // A batch the Mac took: its count of dropped records is told.
  sent(dropped: number): void {
    this.dropped = Math.max(0, this.dropped - dropped)
  }

  // A batch that did not go waits again, ahead of what came since, within the cap.
  returned(records: readonly TelemetryRecord[]): void {
    this.records = [...records, ...this.records]
    this.trim()
  }

  // What waits, as kept in the browser while the page is out of sight.
  kept(): string {
    return JSON.stringify({ records: this.records, dropped: this.dropped })
  }

  // What an earlier page kept: its records, those of the right shape, and its count of dropped.
  restored(text: string, now_ms: number): void {
    let value: unknown

    try {
      value = JSON.parse(text)
    } catch {
      return
    }

    const { records, dropped } = (value ?? {}) as { records?: unknown; dropped?: unknown }

    if (!Array.isArray(records)) return

    for (const one of records.slice(-this.records_max)) {
      const record = telemetry_record_parse(one, now_ms)
      if (record === null) this.dropped += 1
      else this.records.push(record)
    }

    if (typeof dropped === 'number' && Number.isInteger(dropped) && dropped >= 0) {
      this.dropped += Math.min(dropped, telemetry_buffer_records_max)
    }

    this.trim()
  }

  private trim(): void {
    const over = this.records.length - this.records_max

    if (over > 0) {
      this.records = this.records.slice(over)
      this.dropped += over
    }

    assert(this.records.length <= this.records_max, 'the buffer is bounded')
  }
}

const control_selector = [
  '[data-tap]', 'button', 'a[href]', '[role=button]', '[role=tab]', '[role=menuitem]',
  '[role=option]', '[role=radio]', '[role=checkbox]', '[role=switch]', 'input', 'textarea',
  'select', 'summary', '[contenteditable=true]', '.bottom-sheet__tint',
].join(',')

function facts_of(control: Element): ControlFacts {
  const typed = control.matches('input:not([type=checkbox]):not([type=radio]), textarea') ||
    (control instanceof HTMLElement && control.isContentEditable)
  // Only a control's own text, and none of a field's: what is typed is never read.
  const text = typed ? '' : (control.textContent ?? '').trim().slice(0, 200)
  return {
    tap: control.getAttribute('data-tap'),
    aria: control.getAttribute('aria-label'),
    title: control.getAttribute('title'),
    placeholder: control.getAttribute('placeholder'),
    text,
    kind: typed ? 'field' : control.getAttribute('data-kind'),
    role: control.getAttribute('role'),
    tag: control.tagName.toLowerCase(),
    classes: control.getAttribute('class') ?? '',
  }
}

type Where = { scr: string; sheet: string | null; board: string | null }

// Where the page is: the address says the place and the board, the page its tab and its sheet.
export function where_now(page: Document, at: Location): Where {
  const parsed = board_page_parse(at.pathname)
  const board = parsed?.id ?? null
  const tab = page.querySelector('[role=tablist][aria-label="View"] [aria-selected="true"]')
  const tab_word = (tab?.firstChild?.textContent ?? 'overview').trim().toLowerCase()
  const tab_said = tab_word === 'to do' ? 'todo' : tab_word
  const place = place_named(at.search)
  const board_home = board !== null && parsed?.role === 'draw' &&
    page.querySelector('.board-home:not([data-leaving])') !== null
  const scr = board !== null
    ? (board_home ? 'board_home' : 'board')
    : place === 'home' ? `home/${tab_said}`
    : place.startsWith('project-') ? `project/${tab_said}`
    : place
  return { scr: telemetry_word(scr), sheet: sheet_on_top(page), board }
}

function sheet_on_top(page: Document): string | null {
  const open = [...page.querySelectorAll('.bottom-sheet, [role=dialog]')]
  const top = open.at(-1)

  if (top === undefined) return null

  const sheet = top.getAttribute('data-sheet')

  if (sheet !== null) return control_name(sheet)

  const named = top.getAttribute('role') === 'dialog' ? top.getAttribute('aria-label') : null
  const said = named === null ? null : control_name(named)
  return said !== null && known_names.has(said) ? said : 'sheet'
}

type Telling = {
  readonly buffer: TelemetryBuffer
  readonly page: string
  readonly dev: TelemetryDevice
  where: Where
  since_ms: number
  sending: boolean
  rest_ms: number
  rest_until_ms: number
  refused: boolean
  started_on_home: boolean
  home_told: boolean
}

let telling: Telling | null = null

const where_key = (where: Where) => `${where.scr}|${where.sheet ?? ''}|${where.board ?? ''}`
const where_said = (where: Where) =>
  where.sheet === null ? where.scr : `${where.scr}+${where.sheet}`

function record(told: Telling, fields: Partial<TelemetryRecord> & Pick<TelemetryRecord, 'ev'>) {
  if (told.refused) return

  const { scr, sheet, board } = told.where
  told.buffer.push({
    t: Date.now(),
    page: told.page,
    dev: told.dev,
    scr,
    ...(sheet === null ? {} : { sheet }),
    ...(board === null ? {} : { board }),
    ...fields,
  })
}

function screen_look(told: Telling, away = false): void {
  const now: Where = away
    ? { scr: 'away', sheet: null, board: null }
    : where_now(document, location)

  if (where_key(now) === where_key(told.where)) return

  const from = where_said(told.where)
  const ms = performance.now() - told.since_ms
  told.where = now
  told.since_ms = performance.now()
  record(told, { ev: 'screen', from, ms })
}

// A batch never holds one of the page's few connections for long: one the Mac does not answer
// at once is given up, and taken again later, waiting longer each time it is not.
async function send(told: Telling): Promise<void> {
  if (told.sending || told.refused || performance.now() < told.rest_until_ms) return

  const batch = told.buffer.take()

  if (batch === null) return

  told.sending = true
  const headers = { 'content-type': 'application/json' }
  const signal = AbortSignal.timeout(send_wait_ms)
  const init: RequestInit = { method: 'POST', headers, body: batch.body, cache: 'no-store', signal }
  const rest = () => {
    told.buffer.returned(batch.records)
    told.rest_ms = Math.min(rest_ms_max, told.rest_ms * 2)
    told.rest_until_ms = performance.now() + told.rest_ms
  }

  try {
    const response = await page_write(telemetry_path, init)
    reply_unused(response)

    if (response.ok) {
      told.buffer.sent(batch.dropped)
      told.rest_ms = send_every_ms
    } else if (response.status === 429 || response.status >= 500) rest()
    else told.refused = true
  } catch {
    rest()
  } finally {
    told.sending = false
  }
}

// A touch tap whose browser click never came, completed by touch_wake.ts: marked so the
// telemetry record notes it without double-counting.
const recovered_controls = new WeakMap<Element, string>()

export function telemetry_tap_mark(control: Element, from = 'recovered'): void {
  recovered_controls.set(control, from)
}

// This device's storage is full: what it refused, and what takes the most of it, by the app's own
// names for them.
export function telemetry_storage(name: string, most: string, chars: number): boolean {
  if (telling === null) return false

  const fields = { name: telemetry_word(name), from: telemetry_word(most), n: chars }
  record(telling, { ev: 'storage', ...fields })
  return true
}

// Records a touch tap that did not become a click (e.g. cancelled, inert, or hit-test drift).
export function telemetry_tap_miss(from: string, element: Element | null): void {
  if (telling === null || element === null) return

  screen_look(telling)
  record(telling, {
    ev: 'tap',
    ...control_named(facts_of(element)),
    from: telemetry_word(from),
  })
}

function tapped(told: Telling, event: Event): void {
  const target = event.target instanceof Element ? event.target : null
  const control = target?.closest(control_selector) ?? null

  if (control === null) return

  const recovered = recovered_controls.get(control)
  recovered_controls.delete(control)
  screen_look(told)
  record(told, {
    ev: 'tap',
    ...control_named(facts_of(control)),
    ...(recovered === undefined ? {} : { from: telemetry_word(recovered) }),
  })
  setTimeout(() => screen_look(told), screen_after_tap_ms)
}

export function telemetry_install(page: Document): void {
  if (telling !== null) return

  const id = new Uint8Array(4)
  crypto.getRandomValues(id)
  const where = where_now(page, location)
  const told: Telling = {
    buffer: new TelemetryBuffer(),
    page: [...id].map((byte) => byte.toString(16).padStart(2, '0')).join(''),
    dev: device_kind(navigator.userAgent, navigator.maxTouchPoints ?? 0),
    where,
    since_ms: performance.now(),
    sending: false,
    rest_ms: send_every_ms,
    rest_until_ms: 0,
    refused: false,
    started_on_home: where.scr.startsWith('home'),
    home_told: false,
  }
  telling = told
  kept_read(told.buffer)
  record(told, { ev: 'screen', from: 'opened', ms: 0 })
  page.addEventListener('click', (event) => tapped(told, event), { capture: true, passive: true })
  window.addEventListener('popstate', () => screen_look(told))
  page.addEventListener('visibilitychange', () => {
    const hidden = page.visibilityState === 'hidden'
    screen_look(told, hidden)
    kept_write(told, hidden)
  })
  window.addEventListener('pagehide', () => kept_write(told, true))
  setInterval(() => {
    if (page.visibilityState === 'visible') screen_look(told)
  }, screen_look_ms)
  setInterval(() => {
    if (page.visibilityState === 'visible') void send(told)
  }, send_every_ms)
}

// A page out of sight sends nothing: a request it starts then may hold one of the few
// connections a board has while it is away, or be cut off as the phone puts it to sleep. What
// waits is kept in this browser instead, under this page's own name, and the next page to open
// sends it; this one takes its own back as it is seen again.
const kept_prefix = 'yink.telemetry.'

function kept_write(told: Telling, hidden: boolean): void {
  try {
    const key = kept_prefix + told.page
    if (!hidden) localStorage.removeItem(key)
    else localStorage.setItem(key, told.buffer.kept())
  } catch {
    // Storage that is full or forbidden keeps nothing: the records wait in the page alone.
  }
}

function kept_read(buffer: TelemetryBuffer): void {
  try {
    const keys = Object.keys(localStorage).filter((key) => key.startsWith(kept_prefix))

    for (const key of keys) {
      const text = localStorage.getItem(key)
      localStorage.removeItem(key)
      if (text !== null) buffer.restored(text, Date.now())
    }
  } catch {
    // Storage that cannot be read has nothing for this page.
  }
}

// How long Home took to show its data: cold boot from 0 only when the tab opened on Home;
// in-app navigations from a board or project measure from when Home mounted (`opened_ms`).
export function home_load_timing(
  started_on_home: boolean,
  home_told: boolean,
  now_ms: number,
  opened_ms: number,
): { name: 'first' | 'again'; ms: number } {
  const first = !home_told && started_on_home
  return { name: first ? 'first' : 'again', ms: first ? now_ms : Math.max(0, now_ms - opened_ms) }
}

// Home has shown its data: when this tab opened directly on Home, the first time counts from
// page boot; otherwise (in-app navigation from a board or project) it counts from `opened_ms`.
export function telemetry_home_shown(opened_ms: number): void {
  const told = telling

  if (told === null) return

  const timed = home_load_timing(told.started_on_home, told.home_told, performance.now(), opened_ms)
  told.home_told = true
  screen_look(told)
  record(told, { ev: 'load', ...timed })
}
