import { useState, type RefObject } from 'react'
import { assert } from '../shared/assert'
import { yes_shown } from '../shared/answer_yes'
import { agent_tint } from './agent_color'
import { AgentDisc } from './agent_disc'
import { Button } from './button'
import type { Composer } from './chat_state'
import type { YesOpen } from './chat_yes'
import { motion_ms } from './motion'
import { YesThumbs } from './yes_rows'

type Props = {
  open: YesOpen
  agents: readonly string[]
  composer: Pick<Composer, 'yes' | 'say'>
  root: RefObject<HTMLElement>
}

const question_parts = '.yes, .visual-send'

function question_show(root: HTMLElement | null, open: YesOpen): void {
  const rows = [...(root?.querySelectorAll<HTMLElement>('.chat__log > [data-key]') ?? [])]
  const row = rows.find((one) => one.dataset.key === open.row)
  if (row === undefined) return

  const behavior = motion_ms('standard') === 0 ? 'auto' : 'smooth'
  const part = [...row.querySelectorAll(question_parts)].at(-1) ?? row
  part.scrollIntoView({ block: 'center', behavior })
}

export function QuestionWaiting({ open, agents, composer, root }: Props) {
  const [sent, sent_set] = useState<number | null>(null)
  const [first] = open.asks
  assert(first !== undefined, 'a question that waits has words')
  const free = open.drawn?.some((ask) => ask.free === true) === true
  const plain = open.asks.length === 1 && first.choices === undefined && !free
  const show = () => question_show(root.current, open)
  const press = async (choice: number) => {
    sent_set(choice)
    await (open.drawn
      ? composer.say(first.text, choice === 0 ? 'Yes' : 'No')
      : composer.yes(open, [choice]))
    sent_set(null)
  }
  return (
    <section className="chat__waits" aria-label="Question waiting for you">
      <div className="chat__lane">
        <div className="chat__waits-line" style={agent_tint(open.by, agents)}>
          <AgentDisc name={open.by} agents={agents} />
          <Button
            kind="row"
            className="chat__waits-words"
            aria-label={`Go to the question: ${yes_shown(first.text)}`}
            onClick={show}
          >
            <span>{yes_shown(first.text)}</span>
          </Button>
          {plain ? (
            <YesThumbs
              text={first.text}
              pick={sent}
              disabled={sent !== null}
              press={(choice) => void press(choice)}
            />
          ) : (
            <Button kind="action" onClick={show}>
              Answer
            </Button>
          )}
        </div>
      </div>
    </section>
  )
}
