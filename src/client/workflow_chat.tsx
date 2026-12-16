// Edit and Investigate: a new conversation with a fresh agent on the workflow's board, on the
// panel the workflow opened on. One agent is started for it, at the workflow's own model, in a
// chat of its own, and nothing of the board's earlier talk shows. Once it has joined, the chat's
// own composer (as an ask's sheet holds it) stands at the panel's foot with one plain line
// naming the workflow, for the person to finish or send; what is sent then shows as the ask's
// sheet shows work: the agent's line while it works, with Stop, and the answer under its steps.
// The agent is the panel's: put away, however it goes, the agent is ended, joined or not yet.
// The board's chat is read only once an agent is there to read it.

import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { ChatItem } from '../shared/board_chat'
import type { Run, Workflow, WorkflowThinking } from '../shared/workflows'
import { Answered, Drafted, SheetBy, Work } from './ask_sheet'
import { BottomSheet } from './bottom_sheet'
import { ChatComposer } from './chat_composer'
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

// The first words, one plain line: the agent finds the workflow by its name.
export function chat_words(workflow: Workflow, why: ChatWhy): string {
  return why.kind === 'edit'
    ? `Change the workflow ${workflow.name}: `
    : `Why did ${workflow.name} fail?`
}

export function WorkflowChat({ workflow, why, sheet, back, typed }: Props) {
  const board = workflow.board
  const known = use_linked_known(use_ready_board(board))
  const linked = known === true
  const chat = { session: board, linked, online: true, editor: null, viewing: false }
  const talk = use_board_chat(chat, 'sheet')
  const [words] = useState(() => chat_words(workflow, why))
  const { thinkers } = use_workflow_thinkers(board)
  const thinking = thinking_of(workflow, thinkers)
  const fresh = use_fresh_agent({ board, known, talk, words, thinking, open: sheet.open })
  use_typed(typed, talk, words)
  const sent = use_sent(talk)
  const here = fresh.phase === 'joined' && in_chat(talk, fresh.name)
  const foot = here ? (
    <div className="ask-sheet__foot" data-reply="true">
      <ChatComposer role="draw" title="" linked online {...talk} onOpenCanvas={no_canvas} />
    </div>
  ) : undefined
  const lead = <SheetBy back={back} words={workflow.name} onClose={sheet.close} />
  return (
    <BottomSheet {...sheet} lead={lead} title={chat_title[why.kind]} foot={foot}>
      {why.kind === 'investigate' && <p className="workflow-sheet__from">{from_words(why.run)}</p>}
      <FreshSaid fresh={fresh} thinking={thinking} />
      {sent !== null && <SentWork item={sent} board={board} who={fresh.name} />}
    </BottomSheet>
  )
}

const no_canvas = () => undefined

// The panel is named for what it is for; the workflow's name stands over it, beside Back.
const chat_title = { edit: 'Edit', investigate: 'Investigate' } as const

// Where the agent stands until its composer does: starting, or why it could not.
function FreshSaid({ fresh, thinking }: { fresh: Fresh; thinking: WorkflowThinking | null }) {
  if (fresh.phase === 'joined') return null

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

function SentWork({ item, board, who }: { item: ChatItem; board: string; who: string | null }) {
  if (item.reply) return <Answered item={item} ended_ms={item.created_at_ms} />

  return (
    <>
      <Work item={item} board={board} who={who} />
      <Drafted item={item} />
    </>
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

// Tells the page whether the composer holds words the person typed: not empty, and not the
// first words left as they were put there. Gone, the chat holds none.
function use_typed(typed: MutableRefObject<() => boolean>, talk: Talk, words: string) {
  const text = talk.composer.text.trim()
  typed.current = () => text !== '' && text !== words.trim()
  useEffect(
    () => () => {
      typed.current = () => false
    },
    [],
  )
}

// The request sent from here, as the board's chat holds it, once it does.
function use_sent(talk: Talk): ChatItem | null {
  const [request, request_set] = useState<string | null>(null)
  const pending = talk.composer.pending?.request_id ?? null
  useEffect(() => {
    if (pending !== null) request_set(pending)
  }, [pending])
  return talk.chat.items?.find((one) => one.request_id === request) ?? null
}

type Fresh =
  | { readonly phase: 'waiting' | 'starting'; readonly name: null }
  | { readonly phase: 'joined'; readonly name: string }
  | { readonly phase: 'failed'; readonly name: null; readonly said: string }

type FreshAsked = {
  board: string
  known: boolean | null
  talk: Talk
  words: string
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
// started is it, never a run's own agent that joined meanwhile. The chat turns to it, and the
// words go in its composer, unless the person wrote there.
// Put away, the panel ends it: at once once joined, else as soon as it joins.
function use_fresh_agent({ board, known, talk, words, thinking, open }: FreshAsked): Fresh {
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
    const reply = talk.actions.start(agent, undefined, model, effort ?? undefined)
    opening.current = { before: known ? crew : [], reply }
    void reply.then((outcome) => {
      if (outcome === 'done') return

      fresh_set({ phase: 'failed', name: null, said: start_refused[outcome] })
    })
  }, [ready, thinking, open])
  use_joined(talk, opening, name, fresh, fresh_set, words)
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
  words: string,
) {
  const { started } = talk.chat
  useEffect(() => {
    if (fresh.phase !== 'starting' || !opening.current) return

    const joined = started_here(started, opening.current.before)

    if (joined === null) return

    name.current = joined
    fresh_set({ phase: 'joined', name: joined })
  }, [started, fresh.phase])
  const filled = useRef(false)
  useEffect(() => {
    if (fresh.phase !== 'joined') return

    if (!in_chat(talk, fresh.name)) return talk.lane_set(fresh.name)

    if (filled.current) return

    filled.current = true

    if (talk.composer.text.trim() === '') talk.composer.change(words)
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
