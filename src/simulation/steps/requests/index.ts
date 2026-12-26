// Everything a page of Yink asks for by its address, besides boards, projects, people and agents,
// which have parts of their own.

import type { Kit } from '../../world/run'
import type { Step } from '../../world/step'
import { agents_draw_steps } from './agents_draw'
import { approval_rules } from './approvals'
import { between_steps } from './between'
import { claim_steps } from './claims'
import { cut_short_steps } from './cut_short'
import { dropped_begin } from './dropped'
import { every_field_steps } from './every_field'
import { feed_steps, feeds_check } from './feeds'
import { film_steps, films_check } from './films'
import { file_steps, pictures_check } from './files'
import { filing_rules } from './filing'
import { given_up_steps } from './given_up'
import { heard_check } from './heard'
import { heavy_steps } from './heavy'
import { limit_steps } from './limits'
import { makers_begin, makers_check } from './makers'
import { many_steps } from './many'
import { names_server_steps } from './names_server'
import { other_way_steps } from './other_ways'
import { pages_opened, picture_steps } from './pictures'
import { revision_rules } from './revisions'
import { room_steps } from './rooms'
import { again_setup, again_steps } from './sent_again'
import { settings_rules, settings_steps } from './settings'
import { shape_field_steps } from './shape_fields'
import { reads_check, signal_rules, signal_steps } from './signals'
import { sketch_steps } from './sketches'
import { spoken_steps } from './spoken'
import { taken_back_steps } from './taken_back'
import { take_rules, take_steps, takes_check } from './takes'
import { approved_check, talk_steps } from './talk'
import { todo_rules, todo_steps, todos_row } from './todos'
import { row_check, watch_begin } from './watch'
import { things_begin } from './things'
import {
  runs_check, runs_kept_check, workflow_rules, workflow_steps, workflows_row,
} from './workflows'

const rules = [
  ...approval_rules,
  ...filing_rules,
  ...revision_rules,
  ...todo_rules,
  ...workflow_rules,
  ...settings_rules,
  ...signal_rules,
  ...take_rules,
]
const rows = [todos_row, workflows_row]

// What anybody may do in a calm moment, of all parts of the run.
let calm_steps: readonly Step[] = []

export const requests_kit: Kit = {
  begin: async (_, looked) => void (calm_steps = looked.calm_steps),
  setup: (world) => {
    again_setup(world)
    watch_begin(world, rules)
    dropped_begin(world)
    makers_begin(world)
    things_begin(world)
    pages_opened(world)
  },
  steps: [
    ...todo_steps, ...workflow_steps, ...settings_steps, ...signal_steps, ...file_steps,
    ...talk_steps, ...take_steps, ...spoken_steps, ...feed_steps, ...film_steps,
    ...agents_draw_steps, ...taken_back_steps, ...picture_steps, ...sketch_steps,
    ...other_way_steps, ...many_steps, ...again_steps(() => calm_steps),
    ...room_steps, ...heavy_steps, ...claim_steps, ...given_up_steps,
    ...names_server_steps, ...limit_steps, ...every_field_steps, ...shape_field_steps,
    ...between_steps, ...cut_short_steps,
  ],
  checks: [
    async (world, prng) => {
      for (const row of rows) await row_check(world, row)
      await runs_check(world)
      await runs_kept_check(world)
      await reads_check(world)
      await pictures_check(world)
      await films_check(world)
      await takes_check(world)
      await heard_check(world)
      await approved_check(world)
      await feeds_check(world, prng)
      makers_check(world)
    },
  ],
}
