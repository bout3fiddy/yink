import { expect, test } from 'bun:test'
import { parts, visual_read } from '../client/visual_catalog'
import {
  build_chars_max, build_example, start_chars_max, start_instructions, visual_chars_max,
  visual_example, visual_instructions,
} from './visual_lesson'
import {
  build_capability,
  directives,
  visual_capability,
  yes_capability,
} from './whiteboard_directives'

// What an agent is taught to compose is what the chat can draw: every part, and an example that
// the chat's own reader takes.
test('the visuals told of are the ones the chat reads', () => {
  const told = visual_instructions(false).join('\n')
  expect(visual_read(visual_example)).toMatchObject({ ok: true })
  for (const name of ['Column', 'Number', 'Table', 'Chart', 'Drawing']) expect(told).toContain(name)
  expect(told.length).toBeLessThanOrEqual(visual_chars_max)

  const built = visual_instructions(true).join('\n')
  expect(visual_read(build_example, { builds: true })).toMatchObject({ ok: true })
  expect(visual_read(build_example)).toMatchObject({ ok: false })
  const offered = start_instructions.join('\n')
  for (const name of Object.keys(parts)) {
    expect(name === 'Start' ? offered : built).toContain(name)
  }
  expect(built.length).toBeLessThanOrEqual(build_chars_max)

  const example = /\{"root".*$/su.exec(start_instructions.join(''))![0]
  expect(visual_read(example.replace('<16 hex>', '0'.repeat(16)), { builds: true })).toMatchObject({
    ok: true,
  })
  expect(offered.length).toBeLessThanOrEqual(start_chars_max)
})

// An agent no host started reads the directives in place of the primer.
test('an agent that joins by itself is told of visuals while they are on', () => {
  const names = (visuals: boolean, builds = false) => {
    const { data } = directives('/tmp/b', { thumbs: true, visuals, builds })
    return (data as { capabilities: { name: string }[] }).capabilities.map(({ name }) => name)
  }
  expect(names(true)).toContain(visual_capability)
  expect(names(false)).not.toContain(visual_capability)
  expect(names(true)).toContain(yes_capability)
  expect(names(true)).not.toContain(build_capability)

  // One that builds its visuals asks in them, and is told of no second way.
  expect(names(true, true)).toContain(build_capability)
  expect(names(true, true)).not.toContain(visual_capability)
  expect(names(true, true)).not.toContain(yes_capability)
})
