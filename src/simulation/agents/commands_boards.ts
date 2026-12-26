// The commands that say how things are and that put boards and projects in order, as the person or
// an agent runs them.

import { feature_names } from '../../shared/features'
import { pick } from '../outside/chance'
import { anywhere } from '../world/person'
import type { Given, Json, Makings } from './commands'
import { bind, said } from './commands'
import { ledger_of } from './ledger'

// The boards and projects there are, as the command that lists them says.
export async function listed(given: Given): Promise<{ boards: string[]; projects: string[] }> {
  const projects = await given.ask(['project-list', '--json'])
  const sessions = await given.ask(['session-list', '--json'])
  const ids = (list: unknown) =>
    ((list ?? []) as { id: string }[]).map(({ id }) => id).filter((id) => id !== 'default')
  return { boards: ids(sessions?.sessions), projects: ids(projects?.projects) }
}

const session = ({ prng, board }: Given) => prng.chance(0.6) ? ['--session', board] : []

export const makings_boards: Makings = {
  status: { by: 'both', weight: 1.5, make: (given) => ({ args: session(given) }) },
  stop: {
    by: 'you', weight: 0.3,
    make: ({ world }) => world.calm ? null : { args: [] },
  },
  pair: { by: 'you', weight: 0.5, make: () => ({ args: [] }) },
  fetch: {
    by: 'both', weight: 1,
    // Without a page that draws it, it says so.
    make: (given) => ({ args: [...session(given), '--no-open'], works: false }),
  },
  'session-list': { by: 'both', weight: 1, make: () => ({ args: [] }) },
  'project-list': { by: 'both', weight: 1, make: () => ({ args: [] }) },
  'session-create': {
    by: 'both', weight: 1.5,
    make: async (given) => {
      const { prng, world } = given
      const { projects } = await listed(given)
      const { mark, text } = said({ ...given, by: world.you }, 'board name', 80, anywhere)
      const project = projects.length > 0 && prng.chance(0.4)
        ? ['--project', pick(prng, projects)] : []
      return {
        args: ['--name', text, ...project], leaves: { mark, where: 'sessions' },
        done: (json: Json) => {
          const id = json.session as string | undefined
          if (typeof id !== 'string') return
          mark.board = id
          world.boards.add(id)
        },
      }
    },
  },
  'session-rename': {
    by: 'both', weight: 1,
    make: async (given) => {
      const { boards } = await listed(given)
      if (boards.length === 0) return null
      const id = pick(given.prng, boards)
      const { mark, text } = said({ ...given, by: given.world.you }, 'board name', 80, id)
      return { args: ['--session', id, '--name', text], leaves: { mark, where: 'sessions' } }
    },
  },
  'session-move': {
    by: 'both', weight: 1,
    make: async (given) => {
      const { boards, projects } = await listed(given)
      if (boards.length === 0) return null
      const loose = projects.length === 0 || given.prng.chance(0.3)
      const to = loose ? ['--loose'] : ['--project', pick(given.prng, projects)]
      return { args: ['--session', pick(given.prng, boards), ...to] }
    },
  },
  'project-create': {
    by: 'both', weight: 1,
    make: async (given) => {
      const { projects } = await listed(given)
      const { mark, text } = said({ ...given, by: given.world.you }, 'project name', 80, null)
      const inside = projects.length > 0 && given.prng.chance(0.3)
      return {
        args: ['--name', text, ...(inside ? ['--in', pick(given.prng, projects)] : [])],
        leaves: { mark, where: 'sessions' }, works: !inside,
      }
    },
  },
  'project-move': {
    by: 'both', weight: 1,
    make: async (given) => {
      const { projects } = await listed(given)
      if (projects.length === 0) return null
      const top = given.prng.chance(0.4)
      const to = top ? ['--top'] : ['--in', pick(given.prng, projects)]
      // One cannot be put into itself.
      return { args: ['--project', pick(given.prng, projects), ...to], works: top }
    },
  },
  'feature-list': { by: 'both', weight: 0.5, make: () => ({ args: [] }) },
  'feature-on': {
    by: 'you', weight: 0.3,
    make: ({ prng }) => ({ args: ['--name', pick(prng, feature_names)] }),
  },
  'feature-off': {
    by: 'you', weight: 0.3,
    make: ({ world, prng }) => {
      if (world.calm) return null
      const name = pick(prng, feature_names)
      ledger_of(world).features_off.add(name)
      return { args: ['--name', name] }
    },
  },
  'telemetry-summary': {
    by: 'both', weight: 0.7,
    make: ({ prng }) => ({
      args: prng.chance(0.5) ? ['--days', String(prng.between(1, 14))] : [],
    }),
  },
  'feed-list': { by: 'both', weight: 0.7, make: () => ({ args: [] }) },
  'feed-schema': {
    by: 'both', weight: 0.7,
    make: ({ prng }) => ({
      args: ['--feed', 'spending',
        ...(prng.chance(0.4) ? ['--sample', String(prng.between(0, 10))] : [])],
    }),
  },
  'feed-path': {
    by: 'both', weight: 0.5,
    make: ({ prng }) => ({ args: ['--feed', pick(prng, ['spending', 'spending', 'new-one'])] }),
  },
  'feed-query': {
    by: 'both', weight: 1,
    make: ({ prng, world }) => {
      const right = ['SELECT * FROM spent', 'SELECT COUNT(*) AS n FROM spent',
        'WITH a AS (SELECT day FROM spent) SELECT * FROM a']
      const wrong = ['DELETE FROM spent', 'SELECT * FROM spent; DROP TABLE spent', 'SELECT', '',
        'SELECT * FROM nowhere', 'PRAGMA journal_mode = DELETE', 'ATTACH \'x\' AS y']
      const works = world.calm || prng.chance(0.7)
      const sql = pick(prng, works ? right : wrong)
      const piped = prng.chance(0.3)
      return {
        args: ['--feed', 'spending', '--sql', piped ? '-' : sql], input: piped ? sql : null, works,
      }
    },
  },
  'whiteboard-members': {
    by: 'both', weight: 0.7, make: ({ board }) => ({ args: ['--session', board] }),
  },
  'whiteboard-directives': {
    by: 'both', weight: 0.3, make: (given) => ({ args: [...bind(given), '--json'] }),
  },
  'whiteboard-key': { by: 'both', weight: 0.3, make: () => ({ args: [] }) },
}
