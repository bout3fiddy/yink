import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { DefaultColorStyle, DefaultSizeStyle, useEditor, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { guest_owns_shape } from '../shared/canvas_rules'
import {
  guest_shape_meta,
  person_name_length_max,
  type GuestDraftView,
  type PeopleMessage,
} from '../shared/multiplayer'
import { BoardScripts } from './board_scripts'
import { use_board_store } from './board_store'
import { Button } from './button'
import { Cast } from './cast'
import { icon_go, icon_unseen } from './icons'
import {
  guest_knock_poll,
  guest_knock_send,
  invite_info_fetch,
  use_board_multiplayer,
} from './multiplayer_data'
import { PersonDisc } from './multiplayer_owner'
import { ChatButton, ChatDrawer, chat_drawer_id } from './chat_drawer'
import { use_features } from './features_data'
import { Notice } from './notice'
import { pencil_seen, pencil_watch_install, touch_screen } from './finger'
import { finger_board_install } from './finger_board'
import { pencil_chat_boundary, pencil_contact_install } from './pencil_contact'
import { pencil_tools } from './pencil_selection'
import { PeopleComposer, PeopleThread, type PeopleLine } from './people_chat'
import { SketchLayer } from './sketch_layer'
import { Surface } from './surface'
import { ToolStrip } from './tool_strip'
import './multiplayer.css'

const guest_name_key = 'tldraw-sync.guest-name'
const guest_knock_key = 'tldraw-sync.guest-knock'
const guest_ask_key = 'tldraw-sync.guest-ask'

type Knock =
  | { phase: 'checking' }
  | { phase: 'missing' }
  | { phase: 'idle' | 'denied'; board_name: string; owner_name: string }
  | {
      phase: 'waiting'
      code: string
      board_name: string
      owner_name: string
      id: string
      secret: string
    }

type WaitingKnock = Extract<Knock, { phase: 'waiting' }>
type KeptKnock = { code: string; entry: WaitingKnock }

function keep_read(code: string): WaitingKnock | null {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(guest_knock_key) ?? 'null') as
      | Partial<KeptKnock>
      | null
    const entry = kept?.code === code ? kept?.entry : undefined
    if (entry?.phase !== 'waiting' || entry.code !== code) return null
    if (typeof entry.board_name !== 'string' || typeof entry.owner_name !== 'string') return null
    if (!/^[0-9a-f]{16}$/.test(entry.id)) return null
    if (!/^[0-9a-f]{64}$/.test(entry.secret)) return null
    return { ...entry }
  } catch {
    return null
  }
}
function keep_write(code: string, entry: WaitingKnock) {
  try {
    window.sessionStorage.setItem(guest_knock_key, JSON.stringify({ code, entry }))
  } catch {}
}
function keep_clear() {
  try {
    window.sessionStorage.removeItem(guest_knock_key)
    window.sessionStorage.removeItem(guest_ask_key)
  } catch {}
}
type KeptAsk = {
  readonly code: string
  readonly name: string
  readonly board_name: string
  readonly owner_name: string
}
function ask_read(code: string): KeptAsk | null {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(guest_ask_key) ?? 'null') as
      | Partial<KeptAsk>
      | null
    if (kept?.code !== code) return null
    if (typeof kept.name !== 'string' || kept.name.length === 0) return null
    if (typeof kept.board_name !== 'string' || typeof kept.owner_name !== 'string') return null
    return {
      code,
      name: kept.name,
      board_name: kept.board_name,
      owner_name: kept.owner_name,
    }
  } catch {
    return null
  }
}
function ask_write(ask: KeptAsk) {
  try {
    window.sessionStorage.setItem(guest_ask_key, JSON.stringify(ask))
  } catch {}
}
function use_knock_poll(code: string, entry: Knock, set_entry: (next: Knock) => void) {
  useEffect(() => {
    if (entry.phase !== 'waiting' || entry.code !== code) return
    const current = entry
    let phase: 'ready' | 'reading' | 'ended' = 'ready'
    const gone = new AbortController()
    const timer = window.setInterval(() => {
      if (phase !== 'ready') return
      phase = 'reading'
      void guest_knock_poll(current.id, current.secret, gone.signal).then((res) => {
        if (phase !== 'reading') return
        if (!res.ok) {
          if (res.retryable) {
            phase = 'ready'
            return
          }
          keep_clear()
          return set_entry({ phase: 'missing' })
        }
        phase = 'ended'
        if (res.data.state === 'admitted' && res.data.board_url) {
          try {
            window.sessionStorage.setItem('tldraw-sync.guest-mode', '1')
          } catch {}
          window.location.replace(res.data.board_url)
          return
        }
        const { board_name: polled_board, owner_name: polled_owner } = res.data
        const board_name = typeof polled_board === 'string' ? polled_board : current.board_name
        const owner_name = typeof polled_owner === 'string' ? polled_owner : current.owner_name
        if (res.data.state === 'denied') {
          keep_clear()
          return set_entry({ phase: 'denied', board_name, owner_name })
        }
        const next: WaitingKnock = { ...current, board_name, owner_name }
        if (next.board_name !== current.board_name || next.owner_name !== current.owner_name) {
          keep_write(code, next)
          return set_entry(next)
        }
        phase = 'ready'
      })
    }, 1000)
    return () => {
      phase = 'ended'
      window.clearInterval(timer)
      gone.abort()
    }
  }, [code, entry, set_entry])
}

function use_knock_open(code: string, set_entry: (next: Knock) => void) {
  useEffect(() => {
    let alive = true
    const kept = keep_read(code)
    if (kept !== null) {
      set_entry(kept)
      return () => {
        alive = false
      }
    }
    const asked = ask_read(code)
    set_entry({ phase: 'checking' })
    const gone = new AbortController()
    let timer: number | undefined
    const load = (): void => {
      void invite_info_fetch(code, gone.signal).then((found) => {
        if (!alive) return
        if (found.ok) {
          const { board_name, owner_name } = found.data
          return set_entry({ phase: 'idle', board_name, owner_name })
        }
        if (!found.retryable) return set_entry({ phase: 'missing' })
        timer = window.setTimeout(load, 1000)
      })
    }
    const resume = (): void => {
      if (asked === null) return load()
      void guest_knock_send(code, asked.name).then((out) => {
        if (!alive) return
        if (out.ok) {
          keep_clear()
          const next: WaitingKnock = {
            phase: 'waiting',
            code,
            board_name: asked.board_name,
            owner_name: asked.owner_name,
            id: out.data.id,
            secret: out.data.secret,
          }
          keep_write(code, next)
          return set_entry(next)
        }
        if (out.retryable) {
          timer = window.setTimeout(resume, 1000)
          return
        }
        keep_clear()
        load()
      })
    }
    resume()
    return () => {
      alive = false
      window.clearTimeout(timer)
      gone.abort()
    }
  }, [code])
}

function use_knock_state(code: string) {
  const [entry, set_entry] = useState<Knock>(() => keep_read(code) ?? { phase: 'checking' })
  use_knock_open(code, set_entry)

  use_knock_poll(code, entry, set_entry)

  const knock = async (name: string) => {
    if (entry.phase !== 'idle') return null
    const opening = entry
    ask_write({
      code,
      name,
      board_name: opening.board_name,
      owner_name: opening.owner_name,
    })
    const out = await guest_knock_send(code, name)
    if (!out.ok) {
      if (!out.retryable) keep_clear()
      return out.error
    }
    keep_clear()
    const next: WaitingKnock = {
      ...opening,
      phase: 'waiting',
      code,
      id: out.data.id,
      secret: out.data.secret,
    }
    keep_write(code, next)
    set_entry(next)
    return null
  }

  return { entry, knock }
}

export function GuestKnockPage({ code }: { code: string }) {
  const { entry, knock } = use_knock_state(code)
  if (entry.phase === 'missing') {
    return (
      <Door title="This invite has run out" lead="A code works once, for ten minutes.">
        <p className="mp-door__note">Ask whoever invited you for a new code.</p>
      </Door>
    )
  }

  if (entry.phase === 'checking') return <Door title="Finding the board" lead="" />

  const { owner_name: owner, phase: status } = entry
  return (
    <Door title={entry.board_name} lead={`${owner} invites you to`} owner={owner}>
      {status === 'idle' && <KnockForm owner={owner} knock={knock} />}
      {status === 'waiting' && (
        <p className="mp-door__wait" role="status">
          Knocking. {owner} lets you in
          <span className="mp-door__dots" aria-hidden="true" />
        </p>
      )}
      {status === 'denied' && (
        <p className="mp-door__note" role="status">
          {owner} didn’t let you in this time.
        </p>
      )}
    </Door>
  )
}

function guest_name_kept(): string {
  try {
    return window.localStorage.getItem(guest_name_key) ?? ''
  } catch {
    return ''
  }
}

function guest_name_keep(name: string) {
  try {
    window.localStorage.setItem(guest_name_key, name)
  } catch {}
}

function KnockForm(props: { owner: string; knock: (name: string) => Promise<string | null> }) {
  const [name, set_name] = useState(guest_name_kept)
  const [error, set_error] = useState<string | null>(null)

  const submit = async () => {
    const clean = name.trim()
    if (!clean) return set_error('Your name first, so they know who knocks.')
    set_error(null)
    guest_name_keep(clean)
    set_error(await props.knock(clean))
  }

  return (
    <>
      <form
        className="mp-door__ask"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <label className="mp-door__label" htmlFor="mp-door-name">
          Your name
        </label>
        <span className="mp-door__line">
          <input
            id="mp-door-name"
            className="mp-door__name"
            value={name}
            maxLength={person_name_length_max}
            autoComplete="given-name"
            onChange={(event) => set_name(event.target.value)}
          />
          <Button kind="action" type="submit">
            Ask to join {icon_go}
          </Button>
        </span>
      </form>
      {error && <p className="mp-error">{error}</p>}
      <p className="mp-door__note">{props.owner} lets you in. You’ll draw on this board only.</p>
    </>
  )
}

export function GuestEndedPage() {
  return (
    <Door title="The room has closed" lead="Thanks for drawing">
      <p className="mp-door__note">Whoever invited you ended the room, or your pass ran out.</p>
    </Door>
  )
}

type DoorProps = { title: string; lead: string; owner?: string; children?: ReactNode }

function Door({ title, lead, owner, children }: DoorProps) {
  return (
    <main className="mp-door">
      <p className="mp-door__brand">
        <BrandMark />
        Yink
      </p>
      <div className="mp-door__middle">
        <div className="mp-door__perch">
          <Cast who="bird" className="mp-door__bird" />
          <svg className="mp-door__branch" viewBox="0 0 160 12" aria-hidden="true">
            <path d="M3 7 C40 3, 90 10, 157 5" />
          </svg>
        </div>
        {lead && (
          <p className="mp-door__lead">
            {owner && <PersonDisc name={owner} owner />}
            {lead}
          </p>
        )}
        <h1 className="mp-door__title">{title}</h1>
        {children}
      </div>
      <Cast who="plant" className="mp-door__plant" />
      <Cast who="friends" className="mp-door__friends" />
    </main>
  )
}

const mark_bubble = [
  'M62 40 C100 37 140 37 164 40 C178 42 184 52 184 66 C186 90 186 110 184 124 C183 138',
  '176 146 162 147 C134 150 110 150 94 150 C82 164 68 176 52 184 C60 170 62 158 60 146',
  'C46 142 40 132 40 120 C38 100 38 80 40 62 C41 48 50 41 62 40 Z',
].join(' ')
const mark_wave = [
  'M66 126 L67.3 123.7 L68.5 121.8 L69.8 120.5 L71 120 L72.3 120.5 L73.5 121.8 L74.8',
  '123.7 L76 126 L77.3 128.3 L78.5 130.2 L79.8 131.5 L81 132 L82.3 131.5 L83.5 130.2',
  'L84.8 128.3 L86 126 L87.3 123.7 L88.5 121.8 L89.8 120.5 L91 120 L92.3 120.5 L93.5',
  '121.8 L94.8 123.7 L96 126',
].join(' ')

function BrandMark() {
  return (
    <svg className="mp-door__mark" viewBox="0 0 220 220" aria-hidden="true">
      <rect width="220" height="220" rx="50" fill="currentColor" />
      <path d={mark_bubble} className="mp-door__mark-white" />
      <path
        d={mark_wave}
        fill="none"
        stroke="currentColor"
        strokeWidth="7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M112 106C96 80 126 52 160 56C166 82 138 110 112 106Z" fill="currentColor" />
      <path
        d="M153 63L114 104"
        className="mp-door__mark-cut"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <path d="M112 106L96 124" stroke="currentColor" strokeWidth="7" strokeLinecap="round" />
    </svg>
  )
}

type GuestBoardProps = {
  guest: { readonly id: string; readonly board: string; readonly name: string }
  board_name: string
  owner_name: string
}

export function GuestBoardPage(props: GuestBoardProps) {
  const [ended, set_ended] = useState(false)
  useEffect(() => keep_clear(), [])
  if (ended) return <GuestEndedPage />
  return <GuestRoom {...props} onEnd={() => set_ended(true)} />
}

type GuestRoomProps = GuestBoardProps & { onEnd: () => void }

function GuestRoom({ guest, board_name, owner_name, onEnd }: GuestRoomProps) {
  const board = use_board_store('guest', guest.board)
  const mp = use_board_multiplayer(guest.board, true)
  const [editor, set_editor] = useState<Editor | null>(null)
  const { features, scripts } = use_guest_sketches(guest.board)
  const [chat_open, chat_open_set] = useState(true)
  const unread = use_unread(mp.state.messages, guest.id, chat_open)
  useLayoutEffect(() => {
    if (mp.state.revoked) onEnd()
  }, [mp.state.revoked, onEnd])
  use_guest_chat_edge(editor, chat_open)

  if (mp.state.revoked) return null
  if (board.status === 'loading') return <Notice text="Opening the shared board" />
  if (board.status === 'error') return <Notice text="Could not connect to the shared board." />

  return (
    <div className="shell">
      <main className="board board--draw mp-guest" data-chat={chat_open} data-guest-id={guest.id}>
        <Surface
          store={board.store}
          initial_tool="draw"
          onMount={(ed) => {
            set_editor(ed)
            return guest_pen(ed, guest)
          }}
          visibility={scripts.visibility}
          tools={pencil_tools}
        >
          {editor && <ToolStrip />}
          {features?.sketches && <GuestSketches scripts={scripts} board={guest.board} />}
        </Surface>
        <div className="mp-guest-bar">
          <PersonDisc name={guest.name} />
          <span className="mp-guest-bar__board">{mp.state.board_name || board_name}</span>
          <span className="mp-guest-bar__badge">Guest</span>
        </div>
        <div className="corner">
          <ChatButton
            open={chat_open}
            unread={chat_open ? 0 : unread}
            present={null}
            onToggle={() => chat_open_set(!chat_open)}
          />
        </div>
        <ChatDrawer role="draw" half open={chat_open} onClose={() => chat_open_set(false)}>
          <GuestChat
            guest_id={guest.id}
            owner_name={mp.state.owner_name || owner_name}
            messages={mp.state.messages}
            drafts={mp.state.drafts}
            onPost={mp.post_people}
            onDraft={(text) => mp.submit_draft(text, guest_shape_ids(editor, guest), null)}
            onCancel={(id) => void mp.cancel_draft(id)}
          />
        </ChatDrawer>
      </main>
    </div>
  )
}

const guest_views = {
  choose: () => false,
  visibility: () => 'inherit' as const,
}

const nothing_heard = () => () => {}

function use_guest_sketches(board: string) {
  const features = use_features()
  const scripts = useMemo(() => new BoardScripts(board, 'draw', guest_views, () => null), [board])
  return { features, scripts }
}

function GuestSketches({ scripts, board }: { scripts: BoardScripts; board: string }) {
  const editor = useEditor()
  useEffect(() => scripts.attach(editor, nothing_heard, nothing_heard), [editor, scripts])
  return <SketchLayer store={scripts} session={board} guest />
}

function use_unread(messages: readonly PeopleMessage[], guest_id: string, open: boolean) {
  const heard = messages.filter((message) => message.author_id !== guest_id).length
  const [seen, seen_set] = useState(0)
  useEffect(() => {
    if (open) seen_set(heard)
  }, [open, heard])
  return Math.max(0, heard - seen)
}

function guest_pen(editor: Editor, guest: { readonly id: string; readonly name: string }) {
  editor.user.updateUserPreferences({ colorScheme: 'light', isDynamicSizeMode: true })
  editor.updateInstanceState({ isGridMode: true, isPenMode: touch_screen() && pencil_seen() })
  editor.setStyleForNextShapes(DefaultSizeStyle, 's')
  editor.setStyleForNextShapes(DefaultColorStyle, 'blue')
  editor.getInitialMetaForShape = () => guest_shape_meta(guest)
  const stops = [
    pencil_watch_install(editor, null),
    pencil_contact_install(editor),
    finger_board_install(editor),
  ]
  return () => {
    for (const stop of stops.reverse()) stop()
  }
}

function use_guest_chat_edge(editor: Editor | null, chat_open: boolean) {
  useLayoutEffect(() => {
    if (!editor || !chat_open) return

    const room = editor.getContainer().closest<HTMLElement>('.board')
    assert(room !== null, 'the editing surface belongs to a board')
    const drawer = room.querySelector<HTMLElement>(`#${chat_drawer_id}`)
    assert(drawer !== null, 'the open drawer belongs to the guest board')
    return pencil_chat_boundary(editor, drawer, room)
  }, [editor, chat_open])
}

function guest_shape_ids(editor: Editor | null, guest: GuestBoardProps['guest']): string[] {
  return editor
    ? editor
        .getCurrentPageShapes()
        .filter((s) => guest_owns_shape(s, guest))
        .slice(-16)
        .map((s) => s.id)
    : []
}

type ChatProps = {
  guest_id: string
  owner_name: string
  messages: readonly PeopleMessage[]
  drafts: readonly GuestDraftView[]
  onPost: (text: string) => Promise<string | null>
  onDraft: (text: string) => Promise<string | null>
  onCancel: (id: string) => void
}

const ask_receipt: Record<GuestDraftView['state'], (owner: string) => string> = {
  pending: (owner) => `Waiting for ${owner}`,
  accepted: () => 'Sent on',
  dismissed: () => 'Not sent',
}

function guest_lines(props: ChatProps): PeopleLine[] {
  const { owner_name, messages, drafts } = props
  const said: PeopleLine[] = messages.map((message) => ({
    key: message.id,
    mine: message.author_kind === 'guest' && message.author_id === props.guest_id,
    name: message.author_name,
    guest: message.author_kind === 'guest',
    text: message.text,
    at_ms: message.created_at_ms,
  }))
  const asked: PeopleLine[] = drafts.map((draft) => ({
    key: draft.id,
    mine: true,
    name: draft.guest_name,
    guest: true,
    text: draft.text,
    at_ms: draft.created_at_ms,
    label: 'For an agent',
    receipt: ask_receipt[draft.state](owner_name),
    undo:
      draft.state === 'pending'
        ? { word: 'Take back', run: () => props.onCancel(draft.id) }
        : undefined,
  }))
  return [...said, ...asked].sort((a, b) => a.at_ms - b.at_ms)
}

function GuestChat(props: ChatProps) {
  const { owner_name } = props
  const [asking, asking_set] = useState(false)
  const lines = guest_lines(props)
  const send = async (text: string) => {
    const refused = await (asking ? props.onDraft(text) : props.onPost(text))

    if (refused === null) asking_set(false)

    return refused
  }
  return (
    <div className="chat">
      <header className="chat__head">
        <div className="chat__head-row">
          <span className="chat__agent mp-people-chip">People</span>
        </div>
      </header>
      <div className="chat__scroll">
        <PeopleThread
          lines={lines}
          rules={`${owner_name}’s shapes are locked. Earlier chat stays hidden.`}
        />
      </div>
      <PeopleComposer
        key={asking ? 'ask' : 'say'}
        hint={asking ? 'Ask an agent' : `Message ${owner_name}`}
        label={asking ? 'Ask an agent' : 'Message to people'}
        send={send}
        under={
          asking ? (
            <>
              <span>Your scribbles go with it. {owner_name} reads it first.</span>
              <Button kind="quiet" onClick={() => asking_set(false)}>
                Back
              </Button>
            </>
          ) : (
            <>
              <span className="mp-under__said">
                {icon_unseen}
                Agents don’t see this
              </span>
              <Button kind="action" onClick={() => asking_set(true)}>
                Ask an agent
              </Button>
            </>
          )
        }
      />
    </div>
  )
}
