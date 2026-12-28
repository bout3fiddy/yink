// An agent's offer to start another on the board a piece of work belongs on (shared/starts.ts):
// what it is, where, at which model, and the task it would be given, word for word. Start is the
// person's press. From then on the same place says who took it, how it goes and what came of it,
// on every device, and leads to that board.

import { useContext, useState } from 'react'
import { board_draw_path } from '../shared/board_session'
import { start_ask_valid, type StartAsk, type StartShown } from '../shared/starts'
import { Button, ButtonLink } from './button'
import { DrawnReplies } from './drawn_reply'
import { use_features } from './features_data'
import { icon_agent, icon_done } from './icons'
import { start_press, use_starts, type StartOutcome } from './starts_data'
import type { PartProps } from './visual_catalog'

type Props = PartProps<'Start'> & { part: string }

// The model as it is said: "Opus, high".
export function start_model_words({ agent, model, effort }: Partial<StartAsk>): string {
  const name = model ?? agent ?? ''
  const said = /^[a-z]+$/u.test(name) ? name[0]!.toUpperCase() + name.slice(1) : name
  return effort === undefined || model === undefined ? said : `${said}, ${effort}`
}

export function start_words({ phase, who, said }: StartShown): string {
  const name = who ?? 'An agent'
  if (phase === 'starting') return 'Starting'
  if (phase === 'waiting' || phase === 'working') return `${name} is on it`
  if (phase === 'asking') return `${name} has a question for you`
  if (phase === 'done') return said === null ? `${name} is done` : `${name}: ${said}`
  return phase === 'stopped' ? `${name} stopped before finishing` : 'No agent came'
}

export function StartPart({ part, ...offer }: Props) {
  const on = use_features()?.starts === true
  const reply = useContext(DrawnReplies)
  const starts = use_starts(on)
  const [pressing, pressing_set] = useState(false)
  const [outcome, outcome_set] = useState<StartOutcome | null>(null)
  const from = reply?.session ?? null
  const ask = { ...offer, key: `${reply?.key ?? ''} ${part}`, from: from ?? '' }
  const start = starts?.starts.find((one) => one.key === ask.key && one.from === from) ?? null
  const board = starts?.boards[offer.board]
  const model = start_model_words(offer)

  const press = async () => {
    if (pressing || !start_ask_valid(ask)) return
    pressing_set(true)
    outcome_set(await start_press(ask))
    pressing_set(false)
  }

  const open = start === null || start.phase === 'failed'
  const gone = starts !== null && board === undefined
  const ready = on && starts !== null && !gone && reply?.at !== 'writing' && start_ask_valid(ask)
  const told = outcome === 'unpaired' ? 'Pair this device with the computer first'
    : outcome === 'refused' && open ? 'It did not start. Try again'
    : gone ? 'That board is gone'
    : start === null ? null : start_words(start)
  return (
    <div
      className="visual-start"
      data-phase={start?.phase ?? 'offered'}
      role="group"
      aria-label={offer.title}
      aria-busy={pressing || start?.phase === 'starting'}
    >
      <p className="visual-start__title">{offer.title}</p>
      <p className="visual-start__where">
        {board !== undefined && <span>{board}</span>}
        {model !== '' && <span>{model}</span>}
      </p>
      {open && <p className="visual-start__task">{offer.task}</p>}
      {on && (
        <div className="visual-start__line" data-place="start-offer">
          {told !== null && (
            <p className="visual-start__told" aria-live="polite">
              {start?.phase === 'done' && icon_done}
              <span>{told}</span>
            </p>
          )}
          {open && ready && (
            <Button kind="action" disabled={pressing} onClick={() => void press()}>
              {icon_agent}
              {start === null ? 'Start' : 'Start again'}
            </Button>
          )}
          {!open && !gone && start.phase !== 'starting' && (
            <ButtonLink kind="quiet" href={board_draw_path(offer.board)}>
              Open board
            </ButtonLink>
          )}
        </div>
      )}
    </div>
  )
}
