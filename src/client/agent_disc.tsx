// An agent's disc: a small creature on the agent's own colour, in place of an initial. It
// heads the agent's chip beside the field and its answers, so who is speaking is seen before
// the name is read. The name is always written beside it: the creature is never the only way
// to tell agents apart.

import type { Icon } from '@phosphor-icons/react'
import { Acorn } from '@phosphor-icons/react/dist/csr/Acorn'
import { Bird } from '@phosphor-icons/react/dist/csr/Bird'
import { BugBeetle } from '@phosphor-icons/react/dist/csr/BugBeetle'
import { Butterfly } from '@phosphor-icons/react/dist/csr/Butterfly'
import { Cactus } from '@phosphor-icons/react/dist/csr/Cactus'
import { Carrot } from '@phosphor-icons/react/dist/csr/Carrot'
import { Cat } from '@phosphor-icons/react/dist/csr/Cat'
import { Cherries } from '@phosphor-icons/react/dist/csr/Cherries'
import { Feather } from '@phosphor-icons/react/dist/csr/Feather'
import { Fish } from '@phosphor-icons/react/dist/csr/Fish'
import { Ghost } from '@phosphor-icons/react/dist/csr/Ghost'
import { Rabbit } from '@phosphor-icons/react/dist/csr/Rabbit'
import { use_agent_status } from './agent_presence'
import { agent_place } from './agent_color'

// Handed out in the order agents join a board, as the colours are.
const creatures: readonly Icon[] = [
  Acorn,
  Bird,
  Fish,
  Cactus,
  Cat,
  BugBeetle,
  Butterfly,
  Rabbit,
  Ghost,
  Carrot,
  Feather,
  Cherries,
]

// An agent's creature, by its place among its board's agents, as its colour is.
export const agent_creature = (name: string | undefined, agents: readonly string[]): Icon =>
  creatures[agent_place(name, agents) % creatures.length]!

type DiscProps = { name: string | undefined; agents: readonly string[]; board?: string | null }

// Drawn inside an element tinted by `agent_tint`, whose colour it fills. Home draws the same
// disc for an agent of any board (home_work.tsx). Pass `board` when drawing an agent of
// another board so its awake or sleeping badge reads that board's presence.
export function AgentDisc({ name, agents, board }: DiscProps) {
  const status = use_agent_status(name, board)
  const Creature = agent_creature(name, agents)
  return (
    <span className="chat__disc" aria-hidden="true" data-agent-status={status}>
      <Creature weight="fill" focusable="false" />
    </span>
  )
}
