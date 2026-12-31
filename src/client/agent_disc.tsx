import type { Icon } from '@phosphor-icons/react/lib'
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

export const agent_creature = (name: string | undefined, agents: readonly string[]): Icon =>
  creatures[agent_place(name, agents) % creatures.length]!

type DiscProps = { name: string | undefined; agents: readonly string[]; board?: string | null }

export function AgentDisc({ name, agents, board }: DiscProps) {
  const status = use_agent_status(name, board)
  const Creature = agent_creature(name, agents)
  return (
    <span className="chat__disc" aria-hidden="true" data-agent-status={status}>
      <Creature weight="fill" focusable="false" />
    </span>
  )
}
