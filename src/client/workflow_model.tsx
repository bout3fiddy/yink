import { useMemo, type ReactNode } from 'react'
import type { Thinkers } from '../shared/agent_models'
import type { Workflow, WorkflowThinking } from '../shared/workflows'
import { BottomSheet, type SheetPlace } from './bottom_sheet'
import { AgentRows, level_name, use_thinkers } from './chat_agents'
import { agent_models } from './chat_delivery'
import { OpenRow, SwitchRow } from './settings_parts'
import { use_write, workflow_fallback, workflow_thinking } from './workflows_data'

const offered = (thinkers: Record<string, Thinkers> | null) => Object.keys(thinkers ?? {})

export function use_workflow_thinkers(board: string) {
  const models = useMemo(() => () => agent_models(board), [board])
  return { models, thinkers: use_thinkers(models) }
}

export function thinking_of(
  workflow: Workflow,
  thinkers: Record<string, Thinkers> | null,
): WorkflowThinking | null {
  if (workflow.thinking) return workflow.thinking

  const agent = offered(thinkers)[0]
  return agent === undefined ? null : { agent, model: thinkers![agent]!.chosen, effort: null }
}

const model_label = (
  thinking: WorkflowThinking,
  thinkers: Record<string, Thinkers> | null,
): string => {
  const models = thinkers?.[thinking.agent]?.models ?? []
  return models.find((one) => one.id === thinking.model)?.name ?? thinking.model
}

export function thinking_said(
  thinking: WorkflowThinking | null,
  thinkers: Record<string, Thinkers> | null,
  fallback?: WorkflowThinking | null,
): string {
  if (thinking === null) return thinkers === null ? 'Default' : 'No agent set up'

  const model = model_label(thinking, thinkers)

  if (fallback) return `${model} → ${model_label(fallback, thinkers)}`

  return thinking.effort === null ? model : `${model}, Thinking ${level_name(thinking.effort)}`
}

function fallback_default(
  names: readonly string[],
  thinkers: Record<string, Thinkers> | null,
  primary: WorkflowThinking | null,
): WorkflowThinking | null {
  if (thinkers === null || primary === null) return null

  for (const name of names) {
    if (name === primary.agent) continue
    const offered_agent = thinkers[name]
    if (offered_agent) return { agent: name, model: offered_agent.chosen, effort: null }
  }

  const same = thinkers[primary.agent]?.models.find((m) => m.id !== primary.model)
  return same ? { agent: primary.agent, model: same.id, effort: null } : null
}

function fallback_names(
  names: readonly string[],
  thinkers: Record<string, Thinkers> | null,
  primary: WorkflowThinking | null,
): readonly string[] {
  if (thinkers === null || primary === null) return names

  return names.filter((name) => {
    if (name !== primary.agent) return true
    const models = thinkers[name]?.models ?? []
    return models.some((m) => m.id !== primary.model)
  })
}

export function ModelRow({ workflow, onOpen }: { workflow: Workflow; onOpen: () => void }) {
  const { thinkers } = use_workflow_thinkers(workflow.board)
  const said = thinking_said(thinking_of(workflow, thinkers), thinkers, workflow.fallback)
  return <OpenRow name="Model" value={said} onOpen={onOpen} />
}

type Sheet = SheetPlace & { lead: ReactNode; line: null }

type Props = { workflow: Workflow; sheet: Sheet }

type FallbackProps = {
  workflow_id: string
  names: readonly string[]
  thinkers: Record<string, Thinkers>
  kept: WorkflowThinking | null
  fallback: WorkflowThinking | null
  models: () => Promise<Record<string, Thinkers> | null>
  onSave: (next: WorkflowThinking | null) => void
}

function FallbackSection(props: FallbackProps) {
  const { workflow_id, names, thinkers, kept, fallback, models, onSave } = props
  const fb_default = fallback_default(names, thinkers, kept)
  if (fb_default === null) return null

  const fb_names = fallback_names(names, thinkers, kept)
  const primary = kept ? model_label(kept, thinkers) : 'this model'
  const hint =
    fallback !== null
      ? `Used if ${primary} is unavailable or out of credits. Any model except ${primary}.`
      : 'Try one other model if this one is unavailable or out of credits.'
  const exclude = kept
    ? { agent: kept.agent, model: kept.model, why: 'Already your primary model' }
    : undefined
  return (
    <div className="workflow-fallback">
      <SwitchRow
        on={fallback !== null}
        label="Fallback model"
        className="workflow-fallback__switch"
        onToggle={() => onSave(fallback !== null ? null : fb_default)}
      >
        <span className="workflow-fallback__label">Fallback model</span>
      </SwitchRow>
      <p className="workflow-fallback__hint">{hint}</p>
      {fallback !== null && (
        <AgentRows
          key={`${workflow_id}:fallback:${kept?.agent ?? ''}:${kept?.model ?? ''}`}
          names={fb_names}
          verb="Use"
          kept={fallback}
          exclude={exclude}
          models={models}
          press={(name, model, effort) => {
            const other =
              kept && name === kept.agent
                ? thinkers[name]!.models.find((m) => m.id !== kept.model)?.id
                : undefined
            const chosen_model = model ?? other ?? thinkers[name]!.chosen
            onSave({ agent: name, model: chosen_model, effort: effort ?? null })
          }}
        />
      )}
    </div>
  )
}

export function ModelChoice({ workflow, sheet }: Props) {
  const { models, thinkers } = use_workflow_thinkers(workflow.board)
  const save = use_write(workflow.id)
  const names = offered(thinkers)
  const kept = thinking_of(workflow, thinkers)
  const chosen = (thinking: WorkflowThinking) =>
    save.run(() => workflow_thinking(workflow.id, thinking), undefined, 'primary')
  const chosen_fallback = (next: WorkflowThinking | null) =>
    save.run(() => workflow_fallback(workflow.id, next), undefined, 'fallback')
  return (
    <BottomSheet name="model" {...sheet} title="Model">
      {thinkers === null ? (
        <p className="home__none" role="status">
          Asking your Mac for its models.
        </p>
      ) : names.length === 0 ? (
        <p className="home__none">No agent is set up on this Mac.</p>
      ) : (
        <>
          <AgentRows
            key={`${workflow.id}:primary`}
            names={names}
            verb="Use"
            kept={kept ?? undefined}
            models={models}
            press={(name, model, effort) =>
              chosen({
                agent: name,
                model: model ?? thinkers[name]!.chosen,
                effort: effort ?? null,
              })
            }
          />
          <FallbackSection
            workflow_id={workflow.id}
            names={names}
            thinkers={thinkers}
            kept={kept}
            fallback={workflow.fallback ?? null}
            models={models}
            onSave={(next) => void chosen_fallback(next)}
          />
        </>
      )}
      {save.error !== null && (
        <p className="todo__error" role="alert">
          {save.error}
        </p>
      )}
    </BottomSheet>
  )
}
