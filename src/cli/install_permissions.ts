import { assert } from '../shared/assert'
import { permissions_modes, type Permissions } from '../server/agents_config'
import { answer_bytes_max, type Terminal } from './install_terminal'

export const permissions_suggested: Permissions = 'auto'

export const permissions_question = [
  'How much may agents do without asking you first?',
  '  1  Auto: they go ahead, and a reviewer stops anything risky (suggested)',
  '  2  Ask: they ask you on the board before each command or change',
  '  3  Never ask: they do anything at all, unchecked (dangerous)',
].join('\n')

const prompt = 'Choose 1, 2 or 3, or press Return for 1: '
const tries_max = 3

export function permissions_answer(text: string): Permissions | null {
  const answer = text.trim().toLowerCase()
  assert(answer.length <= answer_bytes_max, 'an answer is one short line')

  if (answer === '' || answer === '1' || answer === 'auto') return 'auto'
  if (answer === '2' || answer === 'ask') return 'ask'
  if (answer === '3' || answer === 'never' || answer === 'never-ask') return 'never-ask'
  return null
}

export function permissions_ask(terminal: Terminal): Permissions {
  terminal.write(`${permissions_question}\n`)

  for (let tries = 0; tries < tries_max; tries++) {
    terminal.write(prompt)
    const line = terminal.line()

    if (line === null) break

    const chosen = permissions_answer(line.slice(0, answer_bytes_max))

    if (chosen !== null) {
      assert(permissions_modes.includes(chosen), 'a known way of asking')
      return chosen
    }
  }

  terminal.write('\n')
  return permissions_suggested
}
