// All that has to do with agents: their programs, their life, the commands they and the person run,
// and what must hold of them.

import { agents_install } from '../../agents/install'
import { pages_told_check } from '../../agents/pages_told'
import type { Kit } from '../../world/run'
import { as_agent_steps } from './as_agent'
import { away_steps } from './away'
import { by_hand_steps } from './by_hand'
import { carried_check, carried_steps, shortened_check } from './carried'
import { agents_check } from './checks'
import { every_option_steps } from './every_option'
import { flow_steps } from './flows'
import { form_steps } from './forms'
import { life_steps } from './life'
import { word_steps } from './in_words'
import { limit_steps } from './limits'
import { long_word_steps } from './long_words'
import { command_limit_steps } from './command_limits'
import { moment_steps } from './moments'
import { name_steps } from './names'
import { offered_steps } from './offered'
import { own_folder_steps } from './own_folders'
import { page_steps } from './pages'
import { receiver_steps } from './receivers'
import { rest_check } from './rest'
import { settings_from_steps } from './settings_from'
import { features_on, terminal_steps } from './terminal'
import { turn_end_steps } from './turn_ends'

export const agents_kit: Kit = {
  setup: agents_install,
  steps: [
    ...life_steps, ...flow_steps, ...terminal_steps, ...by_hand_steps, ...receiver_steps,
    ...away_steps, ...limit_steps, ...word_steps, ...carried_steps, ...page_steps,
    ...command_limit_steps, ...long_word_steps, ...as_agent_steps, ...every_option_steps,
    ...own_folder_steps, ...form_steps, ...turn_end_steps, ...name_steps,
    ...settings_from_steps, ...moment_steps, ...offered_steps,
  ],
  // What becomes of those asked after a rest is looked at with all else.
  checks: [rest_check, agents_check, features_on, carried_check, shortened_check, pages_told_check],
}
