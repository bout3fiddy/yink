// Edit and Investigate: a new conversation with a fresh agent on the workflow's board, in the
// sheet the workflow opened on, as an ask's sheet holds a chat. The first agent the chat offers
// is started for it, in a chat of its own, and the sheet shows only what is said from then on:
// not the board's earlier talk, nor other workflows' runs. Once it has joined, the composer holds
// one plain line naming the workflow, for the person to finish or send. Where no agent can be
// started here, the line waits in the composer as it is.

import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { Run, Workflow } from '../shared/workflows'
import { ChatPane } from './chat_pane'
import { use_board_chat } from './chat_state'
import { use_linked } from './use_linked'
import { chat_seen, chat_since, run_when_said, type ChatSeen } from './workflow_words'

export type ChatWhy =
  { readonly kind: 'edit' } | { readonly kind: 'investigate'; readonly run: Run }

type Props = {
  workflow: Workflow
  why: ChatWhy
  typed: MutableRefObject<() => boolean>
  onBoard: (board: string) => void
}

// The first words, one plain line: the agent finds the workflow by its name.
export function chat_words(workflow: Workflow, why: ChatWhy): string {
  return why.kind === 'edit'
    ? `Change the workflow ${workflow.name}: `
    : `Why did ${workflow.name} fail?`
}

export function WorkflowChat({ workflow, why, typed, onBoard }: Props) {
  const board = workflow.board
  const linked = use_linked(board)
  const chat = { session: board, linked, online: true, editor: null, viewing: true }
  const talk = use_board_chat(chat, 'sheet')
  const [words] = useState(() => chat_words(workflow, why))
  use_fresh_agent(talk, words)
  use_typed(typed, talk, words)
  const seen = use_seen(talk)
  return (
    <div className="workflow-sheet__chat">
      {why.kind === 'investigate' && <p className="workflow-sheet__from">{from_words(why.run)}</p>}
      <div className="workflow-sheet__pane">
        <ChatPane
          role="draw"
          title={workflow.name}
          linked={linked}
          online
          {...talk}
          chat={seen === null ? { ...talk.chat, items: null } : chat_since(talk.chat, seen)}
          onOpenCanvas={() => onBoard(board)}
        />
      </div>
    </div>
  )
}

// Which run the agent is asked about: "From the 6 pm run", "From the run of Friday 6 pm".
function from_words(run: Run): string {
  const when = run_when_said(run.started_at_ms, Date.now())
  return when.startsWith('Today ') ? `From the ${when.slice(6)} run` : `From the run of ${when}`
}

type Talk = ReturnType<typeof use_board_chat>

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

// What the board's chat held when the sheet first read it, kept to leave out.
function use_seen(talk: Talk): ChatSeen | null {
  const [seen, seen_set] = useState<ChatSeen | null>(null)
  const { items } = talk.chat
  useEffect(() => {
    if (seen === null && items !== null) seen_set(chat_seen(talk.chat))
  }, [items])
  return seen
}

// Starts the first agent the chat offers once the chat is read, and, once it has joined and the
// chat turned to it, puts the words in its composer. Where none can start, the words go in the
// chat as it stands. Left unsent and unchanged, they go with the sheet: the board's own
// composer keeps no words the person did not write.
function use_fresh_agent(talk: Talk, words: string) {
  const phase = useRef<'reading' | 'starting' | 'done'>('reading')
  const lane_before = useRef<string | null>(null)
  const { items, startable, starting } = talk.chat
  const composer = useRef(talk.composer)
  composer.current = talk.composer
  useEffect(
    () => () => {
      if (composer.current.text === words) composer.current.change('')
    },
    [],
  )
  const fill = () => {
    phase.current = 'done'

    if (talk.composer.text.trim() === '') talk.composer.change(words)
  }
  useEffect(() => {
    if (phase.current !== 'reading' || items === null) return

    const name = startable[0]

    if (name === undefined || starting !== null || talk.actions === undefined) return fill()

    phase.current = 'starting'
    lane_before.current = talk.lane
    void talk.actions.start(name).then((outcome) => {
      if (outcome !== 'done' && phase.current === 'starting') fill()
    })
  }, [items])
  useEffect(() => {
    if (phase.current !== 'starting' || talk.lane === lane_before.current) return

    fill()
  }, [talk.lane])
}
