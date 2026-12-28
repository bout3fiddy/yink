import { expect, test } from 'bun:test'
import { binding_word, primer, primer_chars_max, sketch_example } from './agent_primer'
import { start_instructions, visual_instructions } from './visual_lesson'
import { scene_request_parse } from '../server/native_scene_request'
import { Drawing, script_try } from './script_try'
import { sketch_read } from '../shared/living_sketch'

const binding = '/Users/someone/Projects/git/tldraw-sync/data/agents/0123456789abcdef-x.binding'

// The binding was written into each of a dozen commands, so a Mac whose path was a few
// characters longer took the primer past its budget and the host stopped before the agent
// joined: no agent started in the tests, whose boards sit in a long temporary folder.
test('a binding of any length is named once, and every agent starts', () => {
  for (const file of [binding, `/private/var/folders/${'x'.repeat(900)}/agent.binding`]) {
    const text = primer(file)
    expect(text.split(file)).toHaveLength(2)
    expect(text).toContain(`Your binding is ${file}`)
  }
})

test('every command names the binding by its word', () => {
  const commands = (line: string) => line.includes('yink whiteboard')
  const lines = primer(binding).split('\n').filter(commands)
  expect(lines.length).toBeGreaterThanOrEqual(12)
  for (const line of lines) expect(line).toContain(`--binding ${binding_word}`)
})

test('every to-do command asks for what to do, not only a title', () => {
  const lines = primer(binding).split('\n').filter((line) => /yink todo-(add|suggest)/.test(line))
  expect(lines).toHaveLength(2)
  for (const line of lines) expect(line).toContain('--note <what-to-do>')
})

// What an agent reads before its first stroke stays within its budget, the binding apart.
test('the primer’s own words stay within their budget', () => {
  const lesson = [...visual_instructions(true), ...start_instructions].join(' ').length
  expect(primer(binding).length - binding.length - lesson).toBeLessThanOrEqual(primer_chars_max)
})

// The copyable living-sketch example in the primer parses as a valid one-edit request and runs.
test('the primer living-sketch example parses and runs cleanly on first tap', async () => {
  const raw = JSON.parse(sketch_example) as { adds: Record<string, any>[] }
  const parsed = scene_request_parse({ adds: raw.adds, updates: [], deletes: [] })
  expect(parsed.ok).toBe(true)
  const cap = raw.adds.find((r) => r.id === 'shape:new-cap')!
  const pad = raw.adds.find((r) => r.id === 'shape:new-pad')!
  const sketch = sketch_read(cap.meta)!
  expect(sketch).not.toBeNull()
  const page = { id: 'page:page', typeName: 'page', name: 'Page 1', index: 'a1', meta: {} }
  const records = new Map<string, Record<string, any>>([
    [page.id, page],
    [pad.id, { ...pad, typeName: 'shape', parentId: page.id, rotation: 0, opacity: 1, meta: {} }],
    [cap.id, { ...cap, typeName: 'shape', parentId: page.id, rotation: 0, opacity: 1 }],
  ])
  const tried = await script_try(
    new Drawing(records, page.id),
    sketch.source,
    [{ at: 0.1, tap: { id: 'Pad', x: 180, y: 190 } }],
    1,
    sketch,
  )
  expect(tried.errors).toEqual([])
  expect(tried.refused).toEqual([])
  expect(tried.calls).toContainEqual(
    expect.objectContaining({ kind: 'label', id: 'shape:new-pad', text: '180,190' }),
  )
  expect(tried.calls).toContainEqual(
    expect.objectContaining({
      kind: 'paths',
      paths: [
        { points: [{ x: 166, y: 190 }, { x: 194, y: 190 }], color: 'amber', width: 'thick' },
      ],
    }),
  )
})
