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

// A pipe holds a bounded buffer: a longer answer was cut there when the command exited after
// printing, in any output mode (#179).
for (const mode of ['json', 'human', 'quiet'] as const) {
  test(`${mode} output longer than a pipe holds arrives whole`, async () => {
    const output = path.join(import.meta.dir, 'output.ts')
    const source = `import { outcome_print, printed, success } from ${JSON.stringify(output)}
      process.stdout.isTTY
      const words = 'x'.repeat(500_000)
      outcome_print(success('long', words, words, { words }), ${JSON.stringify(mode)})
      await printed
      process.exit(0)`
    const child = Bun.spawn(['bun', '-e', source], { stdout: 'pipe' })
    await Bun.sleep(150)
    const got = await new Response(child.stdout).text()
    const words = mode === 'json' ? JSON.parse(got).words : got.trimEnd()
    expect(words.length).toBe(500_000)
  })
}
