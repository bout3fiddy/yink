// Edit and Investigate: a chat with a fresh agent on the workflow's board, on the panel the
// workflow opened on. One agent is started for it, at the workflow's own model, told which
// workflow it is for (and which run, for Investigate). Once it has joined, the panel is the
// board's own chat (chat_pane.tsx), kept to that agent's chat alone: its thread, its work and
// answers, and its composer, empty, for the person to talk it through turn by turn.
// The agent is the panel's: put away, however it goes, the agent is ended, joined or not yet.
// The board's chat is read only once an agent is there to read it.

import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { Run, Workflow, WorkflowAbout, WorkflowThinking } from '../shared/workflows'
import { SheetBy } from './ask_sheet'
import { BottomSheet } from './bottom_sheet'
import { ChatPane, type Alone } from './chat_pane'
import { agent_end, chat_fetch } from './chat_delivery'
import { use_board_chat, type AgentOutcome } from './chat_state'
import { linked_read, use_linked_known } from './use_linked'
import { thinking_of, use_workflow_thinkers } from './workflow_model'
import { run_when_said } from './workflow_words'

export type ChatWhy =
  { readonly kind: 'edit' } | { readonly kind: 'investigate'; readonly run: Run }

type Sheet = {
  open: boolean
  line: null
  close: () => void
  pull: boolean
  away: () => void
}

type Props = {
  workflow: Workflow
  why: ChatWhy
  sheet: Sheet
  back: () => void
  typed: MutableRefObject<() => boolean>
}

// What the agent is told it is for: the workflow, and the run Investigate asks about.
export function chat_about(workflow: Workflow, why: ChatWhy): WorkflowAbout {
  const { id } = workflow
  return why.kind === 'edit' ? { workflow: id } : { workflow: id, run: why.run.id }
}

// A device's clock and the Mac's may differ: what is for no chat yet shows from a little before
// the panel opened.
const clocks_apart_ms = 5 * 60_000

export function WorkflowChat({ workflow, why, sheet, back, typed }: Props) {
  const board = workflow.board
  const known = use_linked_known(use_ready_board(board))
  const linked = known === true
  // Its answers are read as they come once its chat is on screen; not before, as it opens.
  const [viewing, viewing_set] = useState(false)
  const chat = { session: board, linked, online: true, editor: null, viewing }
  const talk = use_board_chat(chat, 'sheet')
  const [about] = useState(() => chat_about(workflow, why))
  const [since_ms] = useState(() => Date.now() - clocks_apart_ms)
  const { thinkers } = use_workflow_thinkers(board)
  const thinking = thinking_of(workflow, thinkers)
  const fresh = use_fresh_agent({ board, known, talk, about, thinking, open: sheet.open })
  use_typed(typed, talk)
  const here = fresh.phase === 'joined' && in_chat(talk, fresh.name)
  const alone: Alone | null = here ? { name: fresh.name, since_ms } : null
  useEffect(() => viewing_set(sheet.open && here), [sheet.open, here])
  const lead = <SheetBy back={back} words={workflow.name} onClose={sheet.close} />
  return (
    <BottomSheet {...sheet} lead={lead} title={chat_title[why.kind]}>
      {why.kind === 'investigate' && <p className="workflow-sheet__from">{from_words(why.run)}</p>}
      {alone === null ? (
        <FreshSaid fresh={fresh} thinking={thinking} />
      ) : (
        <div className="workflow-sheet__chat">
          <ChatPane
            role="draw"
            title={workflow.name}
            linked
            online
            {...talk}
            alone={alone}
            onOpenCanvas={no_canvas}
          />
        </div>
      )}
    </BottomSheet>
  )
}

const no_canvas = () => undefined

// The panel is named for what it is for; the workflow's name stands over it, beside Back.
const chat_title = { edit: 'Edit', investigate: 'Investigate' } as const

// Where the agent stands until its chat does: starting, or why it could not.
function FreshSaid({ fresh, thinking }: { fresh: Fresh; thinking: WorkflowThinking | null }) {
  if (fresh.phase === 'failed') {
    return (
      <p className="todo__error" role="alert">
        {fresh.said}
      </p>
    )
  }

  const who = thinking === null ? 'an agent' : thinking.agent
  return (
    <p className="home__none" role="status">
      Starting {who} for this.
    </p>
  )
}

// Which run the agent is asked about: "From the 18:00 run", "From the run of Friday 18:00".
function from_words(run: Run): string {
  const when = run_when_said(run.started_at_ms, Date.now())
  return when.startsWith('Today ') ? `From the ${when.slice(6)} run` : `From the run of ${when}`
}

type Talk = ReturnType<typeof use_board_chat>

// A board with a single chat has no lane to choose (chat_lanes.ts).
function in_chat({ lane, chat }: Talk, name: string) {
  return lane === name || (lane === null && chat.crew.length === 1 && chat.crew[0] === name)
}

// Tells the page whether the composer holds words the person typed. Gone, the chat holds none.
function use_typed(typed: MutableRefObject<() => boolean>, talk: Talk) {
  const text = talk.composer.text.trim()
  typed.current = () => text !== ''
  useEffect(
    () => () => {
      typed.current = () => false
    },
    [],
  )
}

type Fresh =
  | { readonly phase: 'waiting' | 'starting'; readonly name: null }
  | { readonly phase: 'joined'; readonly name: string }
  | { readonly phase: 'failed'; readonly name: null; readonly said: string }

type FreshAsked = {
  board: string
  known: boolean | null
  talk: Talk
  about: WorkflowAbout
  thinking: WorkflowThinking | null
  open: boolean
}

// On this page, wait for an earlier sheet on this board to finish closing before
// reading the roster or starting another agent. Otherwise the earlier sheet's late
// lookup of the last start could end the new one instead (formal/Panels.tla).
const closing = new Map<string, Promise<void>>()

function use_ready_board(board: string) {
  const [ready, set] = useState<string | null>(null)
  useEffect(() => {
    let gone = false
    const previous = closing.get(board)
    if (!previous) set(board)
    else void previous.then(() => { if (!gone) set(board) })
    return () => { gone = true }
  }, [board])
  return ready === board ? board : null
}

type Opening = { before: readonly string[]; reply: Promise<AgentOutcome> }

// One agent started for the panel, once: as soon as it is known who is on the board already
// (nobody, or the crew its chat names), at the workflow's model. The one the board names as
// started is it, never a run's own agent that joined meanwhile. The chat turns to it.
// Put away, the panel ends it: at once once joined, else as soon as it joins.
function use_fresh_agent({ board, known, talk, about, thinking, open }: FreshAsked): Fresh {
  const [fresh, fresh_set] = useState<Fresh>({ phase: 'waiting', name: null })
  const opening = useRef<Opening | null>(null)
  const name = useRef<string | null>(null)
  const { items, crew } = talk.chat
  const ready = known === false || (known === true && items !== null)
  useEffect(() => {
    if (opening.current !== null || !ready || !open || thinking === null) return

    if (talk.actions === undefined) return

    fresh_set({ phase: 'starting', name: null })
    const { agent, model, effort } = thinking
    const reply = talk.actions.start(agent, undefined, model, effort ?? undefined, about)
    opening.current = { before: known ? crew : [], reply }
    void reply.then((outcome) => {
      if (outcome === 'done') return

      fresh_set({ phase: 'failed', name: null, said: start_refused[outcome] })
    })
  }, [ready, thinking, open])
  use_joined(talk, opening, name, fresh, fresh_set)
  use_ended(board, open, name, opening)
  return fresh
}

// The agent ended once, as the panel is put away: when it closes (it stays drawn as it goes)
// or, gone some other way, when it is taken down.
function use_ended(
  board: string,
  open: boolean,
  name: MutableRefObject<string | null>,
  opening: MutableRefObject<Opening | null>,
) {
  const ended = useRef(false)
  const end = useRef(() => {})
  end.current = () => {
    // Strict Mode can run cleanup before the first start. There is nothing
    // to end yet, and a later start must still be ended when the sheet goes.
    if (ended.current || !opening.current) return

    ended.current = true
    const done = fresh_end(board, name.current, opening.current)
    closing.set(board, done)
    void done.then(() => { if (closing.get(board) === done) closing.delete(board) })
  }
  useEffect(() => {
    if (!open) end.current()
  }, [open])
  useEffect(() => () => end.current(), [])
}

const start_refused = {
  refused: 'Could not start an agent here now. Close this and try again.',
  unpaired: 'Pair this device with your Mac to start an agent.',
  changed: 'The models changed. Close this and try again.',
} as const

function use_joined(
  talk: Talk,
  opening: MutableRefObject<Opening | null>,
  name: MutableRefObject<string | null>,
  fresh: Fresh,
  fresh_set: (fresh: Fresh) => void,
) {
  const { started } = talk.chat
  useEffect(() => {
    if (fresh.phase !== 'starting' || !opening.current) return

    const joined = started_here(started, opening.current.before)

    if (joined === null) return

    name.current = joined
    fresh_set({ phase: 'joined', name: joined })
  }, [started, fresh.phase])
  useEffect(() => {
    if (fresh.phase === 'joined' && !in_chat(talk, fresh.name)) talk.lane_set(fresh.name)
  }, [fresh, talk.lane, talk.chat.crew])
}

// The agent this panel started, as the board names it: the one the person last started there,
// never one that was there before (workflow runs' own agents the board leaves out itself).
function started_here(started: string | undefined, before: readonly string[]): string | null {
  return started === undefined || before.includes(started) ? null : started
}

// How long an agent started for a panel put away is waited for, to end it: as long as Start
// waits for one to join.
const join_wait_ms = 120_000
const join_look_ms = 2_000

// The panel's agent ended as the panel goes: by name once it has joined; else looked for, by
// who was on the board before, until it joins or the wait runs out. The board's chat is asked
// only once an agent is linked there, so no refusal is asked for.
async function fresh_end(board: string, name: string | null, { before, reply }: Opening) {
  if ((await reply) !== 'done') return

  if (name !== null) {
    await agent_end(board, name).catch(() => false)
    return
  }

  const until_ms = Date.now() + join_wait_ms
  while (Date.now() < until_ms) {
    const status = await linked_read(board, AbortSignal.timeout(join_look_ms * 2))
      .then((answer) => (answer.ok ? answer.json() : null))
      .catch(() => null)
    const chat = status?.linked === true ? await chat_fetch(board, null).catch(() => null) : null
    const joined = chat && !('denied' in chat) ? started_here(chat.started, before) : null

    if (joined) {
      await agent_end(board, joined).catch(() => false)
      return
    }

    await new Promise((done) => window.setTimeout(done, join_look_ms))
  }
}
