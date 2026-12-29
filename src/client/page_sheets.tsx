import { useEffect, useRef } from 'react'
import type { AgentNow } from '../shared/board_agents_now'
import type { Ask } from '../shared/board_asks'
import type { BoardProject } from '../shared/board_project'
import type { BoardSession } from '../shared/board_session'
import { AskSheet, use_sheet_turns } from './ask_sheet'
import { board_home_hold } from './board_home_open'
import { motion_ms } from './motion'
import { TodoDetailSheet } from './todo_sheet'
import type { use_page_views } from './workflow_view'
import { WorkflowSheet } from './workflow_sheet'

type Props = {
  views: ReturnType<typeof use_page_views>
  asks: readonly Ask[]
  list: readonly BoardSession[]
  projects: readonly BoardProject[]
  agents: readonly AgentNow[]
  untickable: (ask: Ask) => boolean
  tick: (ask: Ask, checked: boolean) => void
  onChoose: (id: string) => void
}

export function PageSheets({ views, asks, list, projects, agents, ...props }: Props) {
  const { todo, flow, ask, ask_set } = views
  const { untickable, tick } = props
  const onChoose = use_left_first(props.onChoose)
  const kind =
    ask !== null ? 'ask' : todo.selected !== null ? 'todo' : flow.selected !== null ? 'flow' : null
  const { turns, turned } = use_sheet_turns(kind)
  return (
    <>
      <AskSheet
        key={turns}
        {...{ ask, asks, list, untickable, onOpen: ask_set, onTick: tick, onChoose, turned }}
      />
      {todo.enabled && (
        <TodoDetailSheet
          key={turns}
          item={todo.selected}
          projects={projects}
          boards={list}
          muted_boards={todo.snapshot.state?.muted_boards ?? []}
          onClose={todo.close_detail}
          onChooseBoard={onChoose}
          turned={turned}
        />
      )}
      {flow.enabled && (
        <WorkflowSheet
          key={turns}
          workflow={flow.selected}
          state={flow.snapshot.state}
          boards={list}
          agents={agents}
          onClose={flow.close}
          typed={flow.typed}
          onChooseBoard={onChoose}
          turned={turned}
        />
      )}
    </>
  )
}

function use_left_first(go: (id: string) => void) {
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => {
    window.clearTimeout(timer.current)
    board_home_hold(null)
  }, [])
  return (id: string) => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => go(id), motion_ms('standard'))
  }
}
