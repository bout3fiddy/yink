import { expect, test } from 'bun:test'
import { parts, visual_read } from '../client/visual_catalog'
import { visual_chars_max, visual_example, visual_instructions } from './visual_lesson'
import { directives, visual_capability } from './whiteboard_directives'

// What an agent is taught to compose is what the chat can draw: every part, and an example that
// the chat's own reader takes.
test('the visuals told of are the ones the chat reads', () => {
  const told = visual_instructions.join('\n')
  expect(visual_read(visual_example)).toMatchObject({ ok: true })
  for (const name of Object.keys(parts)) expect(told).toContain(name)
  expect(told.length).toBeLessThanOrEqual(visual_chars_max)
})

// An agent no host started reads the directives in place of the primer.
test('an agent that joins by itself is told of visuals while they are on', () => {
  const names = (visuals: boolean) => {
    const { data } = directives('/tmp/b', { thumbs: true, visuals })
    return (data as { capabilities: { name: string }[] }).capabilities.map(({ name }) => name)
  }
  expect(names(true)).toContain(visual_capability)
  expect(names(false)).not.toContain(visual_capability)
})
