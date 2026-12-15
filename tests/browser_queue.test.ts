import { expect, test } from 'bun:test'
import { browser_output } from './browser_queue'

test('Playwright clears only its own output while another run owns this tree', () => {
  const owner = { pid: 10, cwd: '/tree' }
  const output = (pid: number) => browser_output('/tree', pid, owner)
  expect(output(11)).not.toBe(output(10))
  expect(output(12)).not.toBe(output(11))
  expect(output(11)).toBe('test-results/queued-11')
  expect(browser_output('/tree', 11, null)).toBe('test-results')
  expect(browser_output('/other', 11, owner)).toBe('test-results')
})
