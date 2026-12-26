// The commands for to-dos, for workflows and for who belongs to a board.

import { pick } from '../outside/chance'
import type { Given, Json, Makings } from './commands'
import { bind, said } from './commands'
import { ledger_of, workflow_noted, workflow_played } from './ledger'

type Workflow = { id: string; board: string; name: string }
type Run = { id: string; phase: string; board: string }

async function workflows(given: Given): Promise<{ workflows: Workflow[]; runs: Run[] }> {
  const told = await given.ask(['workflow-list', ...bind(given), '--json'])
  return { workflows: told?.workflows ?? [], runs: told?.runs ?? [] }
}

async function workflow_some(given: Given): Promise<Workflow | null> {
  const all = (await workflows(given)).workflows
  return all.length === 0 ? null : pick(given.prng, all)
}

const schedule = ({ prng }: Given): string[] => prng.chance(0.5) ? [] : [
  '--at', pick(prng, ['09:00', '00:00', '23:59', '09:40,15:00,21:00']),
  ...(prng.chance(0.5) ? ['--days', pick(prng, ['daily', 'weekdays', 'mon,thu'])] : []),
  ...(prng.chance(0.3) ? ['--until', 'done', '--done-means', 'Everything is done'] : []),
]

async function member_some(given: Given) {
  const told = await given.ask(['whiteboard-members', '--session', given.board, '--json'])
  const members = (told?.members ?? []) as { id: string; label: string }[]
  return members.length === 0 ? null
    : { id: pick(given.prng, members).id, revision: String(told!.revision) }
}

export const makings_work: Makings = {
  'todo-list': { by: 'both', weight: 1, make: () => ({ args: [] }) },
  'todo-suggest': {
    by: 'agent', weight: 1.2,
    make: (given) => {
      const { mark, text } = said(given, 'to-do', 80, given.board)
      return {
        args: [...bind(given), '--title', text, '--note', 'Do it. Then it is done.', '--json'],
        // Only so many may wait at once.
        leaves: { mark, where: 'todos' }, works: false,
      }
    },
  },
  'todo-add': {
    by: 'both', weight: 1.2,
    make: (given) => {
      const { mark, text } = said(given, 'to-do', 80, given.binding === null ? null : given.board)
      const event = given.events.at(-1)
      if (given.binding !== null && event === undefined) return null
      const asked = given.binding === null ? []
        : [...bind(given), '--requested-by', event!, '--note', 'Do it. Then it is done.']
      return {
        args: [...asked, '--title', text, '--json'], leaves: { mark, where: 'todos' },
        works: given.binding === null,
      }
    },
  },
  'workflow-list': { by: 'both', weight: 1, make: (given) => ({ args: bind(given) }) },
  'workflow-add': {
    by: 'both', weight: 1.5,
    make: (given) => {
      const { board, binding } = given
      const recipe = said(given, 'workflow recipe', 1000, board)
      const name = said(given, 'workflow name', 60, board)
      const where = binding === null ? ['--board', board] : bind(given)
      return {
        args: [
          ...where, '--name', name.text, '--recipe', recipe.text, ...schedule(given), '--json',
        ],
        leaves: { mark: recipe.mark, where: 'workflows' },
        done: (json: Json) => workflow_noted(given.world, json.workflow?.id, recipe.mark.word),
      }
    },
  },
  'workflow-change': {
    by: 'both', weight: 1,
    make: async (given) => {
      const one = await workflow_some(given)
      if (one === null) return null
      const { mark, text } = said(given, 'workflow recipe', 1000, one.board)
      const what = pick(given.prng, [['--recipe', text], ['--recipe', text, '--at', '10:00'],
        ['--schedule', 'off']])
      const said_new = what[0] === '--recipe'
      return {
        args: [...bind(given), '--id', one.id, ...what, '--json'],
        ...(said_new && { leaves: { mark, where: 'workflows' as const } }),
        // One without a schedule has none to switch off.
        works: said_new,
        done: () => said_new && workflow_noted(given.world, one.id, mark.word),
      }
    },
  },
  'workflow-play': {
    by: 'both', weight: 2,
    make: async (given) => {
      const one = await workflow_some(given)
      if (one === null) return null
      const { prng } = given
      const key = prng.chance(0.4) ? `key-${prng.below(4)}` : null
      return {
        args: [...bind(given), '--id', one.id, ...(key === null ? [] : ['--key', key]), '--json'],
        // One plays at a time.
        works: false,
        done: ({ run }: Json) => key !== null && workflow_played(given.world, one.id, key, run?.id),
      }
    },
  },
  'workflow-stop': {
    by: 'both', weight: 0.7,
    make: async (given) => {
      const { runs } = await workflows(given)
      if (runs.length === 0) return null
      const run = pick(given.prng, runs).id
      return { args: [...bind(given), '--run', run, '--json'], works: false }
    },
  },
  'workflow-done': {
    by: 'both', weight: 0.5,
    make: async (given) => {
      const one = await workflow_some(given)
      return one === null ? null
        : { args: [...bind(given), '--id', one.id, '--why', 'It is done', '--json'], works: false }
    },
  },
  'workflow-remove': {
    by: 'both', weight: 0.5,
    make: async (given) => {
      const one = await workflow_some(given)
      if (one === null) return null
      return {
        args: [...bind(given), '--id', one.id, '--json'], works: false,
        done: () => workflow_noted(given.world, one.id, null),
      }
    },
  },
  'whiteboard-join': {
    by: 'you', weight: 0.7,
    make: (given) => {
      const { prng, world, board } = given
      const out = `${given.cwd}/joined-${prng.below(1e6)}.binding`
      const label = pick(prng, ['Terminal', 'Otter', 'Badger', 'Heron', 'Stoat'])
      return {
        args: ['--session', board, '--label', label, '--out', out, '--json'],
        // Names are taken once, and a board has room for so many.
        works: false,
        done: () => ledger_of(world).joined(out, board),
      }
    },
  },
  'whiteboard-revoke': {
    by: 'you', weight: 0.4,
    make: async (given) => {
      const one = await member_some(given)
      if (one === null) return null
      const ledger = ledger_of(given.world)
      return {
        args: ['--session', given.board, '--member', one.id, '--revision', one.revision, '--json'],
        done: () => ledger.ended(given.board, one.id),
      }
    },
  },
  'whiteboard-replace': {
    by: 'you', weight: 0.4,
    make: async (given) => {
      const one = await member_some(given)
      if (one === null) return null
      const ledger = ledger_of(given.world)
      const out = `${given.cwd}/instead-${given.prng.below(1e6)}.binding`
      return {
        args: ['--session', given.board, '--member', one.id, '--revision', one.revision,
          '--label', `Next${given.prng.below(1000)}`, '--out', out, '--json'],
        done: () => {
          ledger.ended(given.board, one.id)
          ledger.joined(out, given.board)
        },
      }
    },
  },
  'whiteboard-link': {
    by: 'you', weight: 0.4,
    make: (given) => {
      const { prng } = given
      const some = prng.below(3)
      // Whoever goes on in a terminal links again with the file they had, or brings it as a proof
      // for another.
      const files = [...given.world.mac.files.all()].map(({ file }) => file).filter((file) =>
        file.startsWith(`${given.cwd}/`) && /\/(owner|attached)-[^/]*\.binding$/.test(file))
      const kept = files.length > 0 && prng.chance(0.6) ? pick(prng, files) : null
      const theirs = /-(\d)-\d+\.binding$/.exec(kept ?? '')?.[1]
      const owner = `terminal-${prng.chance(0.8) ? theirs ?? some : some}`
      const out = kept ?? `${given.cwd}/owner-${some}-${prng.below(1e6)}.binding`
      const proof = kept === null && files.length > 0 && prng.chance(0.4)
        ? ['--binding', pick(prng, files)] : []
      return {
        args: ['--protocol', '4', '--owner', owner, '--out', out, ...proof, '--json'],
        works: false,
      }
    },
  },
  'whiteboard-inspect': {
    by: 'you', weight: 0.4,
    make: ({ board, prng }) => ({
      args: ['--owner', `terminal-${prng.below(3)}`, '--target', board, '--json'], works: false,
    }),
  },
  'whiteboard-attach': {
    by: 'you', weight: 0.4,
    make: async (given) => {
      const { board, prng } = given
      const some = prng.below(3)
      const owner = `terminal-${some}`
      const seen = await given.ask(['whiteboard-inspect', '--owner', owner, '--target', board,
        '--json'])
      if (typeof seen?.revision !== 'string') return null
      const out = `${given.cwd}/attached-${some}-${prng.below(1e6)}.binding`
      const name = (value: unknown) => typeof value === 'string' ? value : '~'
      return {
        args: ['--owner', owner, '--target', board, '--revision', seen.revision, '--leave',
          name(seen.leave), '--displace', name(seen.displace), '--interrupt', name(seen.recovery),
          '--out', out, '--json'],
        works: false,
      }
    },
  },
}
