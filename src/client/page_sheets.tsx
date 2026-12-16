// The sheets a page of work opens, Home's and a project's: an ask's, a to-do's and a workflow's.
// They are the page's one sheet (use_page_views): at most one of them is ever open.

import type { AgentNow } from '../shared/board_agents_now'
import type { Ask } from '../shared/board_asks'
import type { BoardProject } from '../shared/board_project'
import type { BoardSession } from '../shared/board_session'
import { AskSheet } from './ask_sheet'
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
  const { untickable, tick, onChoose } = props
  return (
    <>
      <AskSheet {...{ ask, asks, list, untickable, onOpen: ask_set, onTick: tick, onChoose }} />
      {todo.enabled && (
        <TodoDetailSheet
          item={todo.selected}
          projects={projects}
          boards={list}
          muted_boards={todo.snapshot.state?.muted_boards ?? []}
          onClose={todo.close_detail}
          onChooseBoard={onChoose}
        />
      )}
      {flow.enabled && (
        <WorkflowSheet
          workflow={flow.selected}
          state={flow.snapshot.state}
          boards={list}
          agents={agents}
          onClose={flow.close}
          typed={flow.typed}
          onChooseBoard={onChoose}
        />
      )}
    </>
  )
}
