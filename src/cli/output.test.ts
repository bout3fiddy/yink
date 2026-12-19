import { expect, test } from 'bun:test'
import path from 'node:path'
import type { WorkflowThinking } from '../shared/workflows'
import { models_said } from './workflow_commands'

const opus: WorkflowThinking = { agent: 'Claude', model: 'opus', effort: null }
const neon: WorkflowThinking = { agent: 'Antigravity', model: 'gemini-4-neon', effort: 'xhigh' }

test('a workflow is listed with its fallback after its model', () => {
  expect(models_said({ thinking: neon, fallback: opus })).toBe(
    'Antigravity gemini-4-neon at xhigh → Claude opus',
  )
  expect(models_said({ thinking: neon, fallback: null })).toBe('Antigravity gemini-4-neon at xhigh')
  expect(models_said({ thinking: null, fallback: opus })).toBeNull()
})

// A pipe holds 64 KB: a longer answer was cut there when the command exited after printing.
test('json longer than a pipe holds arrives whole', async () => {
  const output = path.join(import.meta.dir, 'output.ts')
  const source = `import { outcome_print, printed, success } from ${JSON.stringify(output)}
    process.stdout.isTTY
    outcome_print(success('long', '', '', { words: 'x'.repeat(200_000) }), 'json')
    await printed
    process.exit(0)`
  const child = Bun.spawn(['bun', '-e', source], { stdout: 'pipe' })
  const printed = await new Response(child.stdout).text()
  expect(JSON.parse(printed).words.length).toBe(200_000)
})
