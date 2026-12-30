import { useEffect, useMemo, type MutableRefObject } from 'react'
import type { Run, Workflow, WorkflowAbout } from '../shared/workflows'
import { SheetBy } from './ask_sheet'
import { BottomSheet, type SheetPlace } from './bottom_sheet'
import { ChatPane } from './chat_pane'
import { use_board_chat, type AgentActions } from './chat_state'
import { use_linked_known } from './use_linked'
import { run_when_said } from './workflow_words'

export type ChatWhy =
  { readonly kind: 'edit' } | { readonly kind: 'investigate'; readonly run: Run }

type Sheet = SheetPlace & { line: null }

type Props = {
  workflow: Workflow
  why: ChatWhy
  sheet: Sheet
  back: () => void
  open_board: (board: string) => void
  typed: MutableRefObject<() => boolean>
}

const no_chats: readonly string[] = []

export function WorkflowChat({ workflow, why, sheet, back, open_board, typed }: Props) {
  const board = workflow.board
  const known = use_linked_known(sheet.open ? board : null)
  const [linked, linked_asking] = [known === true, known === null]
  const chats = workflow.chats ?? no_chats
  const where = { session: board, online: true, editor: null, viewing: sheet.open }
  const chat = { ...where, linked, linked_asking, chats }
  const talk = use_board_chat(chat, 'sheet')
  const run = why.kind === 'investigate' ? why.run.id : undefined
  const actions = use_about(talk.actions, workflow.id, run)
  use_typed(typed, talk.composer.text)
  const lead = <SheetBy back={back} words={workflow.name} onClose={sheet.close} />
  return (
    <BottomSheet name="workflow-chat" {...sheet} lead={lead} title={chat_title[why.kind]}>
      {why.kind === 'investigate' && <p className="workflow-sheet__from">{from_words(why.run)}</p>}
      <div className="workflow-sheet__chat">
        <ChatPane
          role="stage"
          title={workflow.name}
          viewing={sheet.open}
          linked={linked}
          linked_asking={linked_asking}
          online
          {...talk}
          actions={actions}
          empty={empty_words[why.kind]}
          onOpenCanvas={() => open_board(board)}
        />
      </div>
    </BottomSheet>
  )
}

const chat_title = { edit: 'Edit', investigate: 'Investigate' } as const
const empty_words = {
  edit: 'Say what to change. Pictures and voice go along with the words.',
  investigate: 'Ask what went wrong. Pictures and voice go along with the words.',
} as const

function use_about(actions: AgentActions, workflow: string, run: string | undefined) {
  return useMemo((): AgentActions => {
    const about: WorkflowAbout = run === undefined ? { workflow } : { workflow, run }
    const start: AgentActions['start'] = (agent, chat, model, effort) =>
      actions.start(agent, chat, model, effort, about)
    return { ...actions, start }
  }, [actions, workflow, run])
}

function from_words(run: Run): string {
  const when = run_when_said(run.started_at_ms, Date.now())
  return when.startsWith('Today ') ? `From the ${when.slice(6)} run` : `From the run of ${when}`
}

function use_typed(typed: MutableRefObject<() => boolean>, text: string) {
  typed.current = () => text.trim() !== ''
  useEffect(
    () => () => {
      typed.current = () => false
    },
    [],
  )
}
