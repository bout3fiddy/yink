// Which model runs a workflow, on the panel its sheet stands on. Every run is a fresh agent of
// the model and thinking level chosen here, started for the run and gone after it; a workflow
// with none chosen yet runs at the computer's default, the first agent Start offers, at the
// model its program starts with. The choices are the board's own Start rows (chat_agents.tsx):
// every agent Start offers, with the models and levels its program offers. Each press saves at
// once.

import { useMemo, type ReactNode } from 'react'
import type { Thinkers } from '../shared/agent_models'
import type { Workflow, WorkflowThinking } from '../shared/workflows'
import { BottomSheet } from './bottom_sheet'
import { AgentRows, level_name, use_thinkers } from './chat_agents'
import { agent_models } from './chat_delivery'
import { OpenRow } from './settings_parts'
import { use_write, workflow_thinking } from './workflows_data'

// The agents Start offers with their models, in Start's order: any of them runs a workflow.
const offered = (thinkers: Record<string, Thinkers> | null) => Object.keys(thinkers ?? {})

// The models this computer's agents offer, asked of the workflow's board.
export function use_workflow_thinkers(board: string) {
  const models = useMemo(() => () => agent_models(board), [board])
  return { models, thinkers: use_thinkers(models) }
}

// The model a workflow runs with: its own, or, where it has none yet, the default the host runs
// it with: the first agent Start offers, at the model its program starts with.
export function thinking_of(
  workflow: Workflow,
  thinkers: Record<string, Thinkers> | null,
): WorkflowThinking | null {
  if (workflow.thinking) return workflow.thinking

  const agent = offered(thinkers)[0]
  return agent === undefined ? null : { agent, model: thinkers![agent]!.chosen, effort: null }
}

// As the Model row says it, the model and level as the chat names them: "Opus, Thinking High".
export function thinking_said(
  thinking: WorkflowThinking | null,
  thinkers: Record<string, Thinkers> | null,
): string {
  if (thinking === null) return thinkers === null ? 'Default' : 'No agent set up'

  const models = thinkers?.[thinking.agent]?.models ?? []
  const model = models.find((one) => one.id === thinking.model)?.name ?? thinking.model
  return thinking.effort === null ? model : `${model}, Thinking ${level_name(thinking.effort)}`
}

// The row on a workflow's sheet that says which model runs it and opens the choice.
export function ModelRow({ workflow, onOpen }: { workflow: Workflow; onOpen: () => void }) {
  const { thinkers } = use_workflow_thinkers(workflow.board)
  const said = thinking_said(thinking_of(workflow, thinkers), thinkers)
  return <OpenRow name="Model" value={said} onOpen={onOpen} />
}

type Sheet = {
  open: boolean
  lead: ReactNode
  line: null
  close: () => void
  pull: boolean
  away: () => void
}

type Props = { workflow: Workflow; sheet: Sheet }

export function ModelChoice({ workflow, sheet }: Props) {
  const { models, thinkers } = use_workflow_thinkers(workflow.board)
  const save = use_write()
  const names = offered(thinkers)
  const kept = thinking_of(workflow, thinkers)
  const chosen = (thinking: WorkflowThinking) =>
    save.run(() => workflow_thinking(workflow.id, thinking))
  return (
    <BottomSheet {...sheet} title="Model">
      {thinkers === null ? (
        <p className="home__none" role="status">
          Asking your Mac for its models.
        </p>
      ) : names.length === 0 ? (
        <p className="home__none">No agent is set up on this Mac.</p>
      ) : (
        <AgentRows
          key={kept === null ? 'none' : `${kept.agent} ${kept.model} ${kept.effort}`}
          names={names}
          verb="Use"
          kept={kept ?? undefined}
          models={models}
          press={(name, model, effort) =>
            chosen({ agent: name, model: model ?? thinkers[name]!.chosen, effort: effort ?? null })
          }
        />
      )}
      {save.error !== null && (
        <p className="todo__error" role="alert">
          {save.error}
        </p>
      )}
    </BottomSheet>
  )
}
