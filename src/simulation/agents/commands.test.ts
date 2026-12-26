// Every command Yink has is run by somebody in a run, or is left out for a reason that is given.

import { expect, test } from 'bun:test'
import { commands } from '../../cli/command_names'
import { commands_excluded, commands_uncovered } from './commands'

test('every command of yink is run, or left out with a reason', () => {
  expect(commands_uncovered()).toEqual([])
  for (const [name, reason] of Object.entries(commands_excluded)) {
    expect(commands as readonly string[]).toContain(name)
    expect(reason.length).toBeGreaterThan(20)
  }
})
