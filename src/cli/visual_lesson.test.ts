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

test('an agent that joins by itself is told of visuals while they are on', () => {
  const names = (visuals: boolean, builds = false) => {
    const { data } = directives('/tmp/b', { thumbs: true, visuals, builds })
    return (data as { capabilities: { name: string }[] }).capabilities.map(({ name }) => name)
  }
  expect(names(true)).toContain(visual_capability)
  expect(names(false)).not.toContain(visual_capability)
  expect(names(true)).toContain(yes_capability)
  expect(names(true)).not.toContain(build_capability)

  expect(names(true, true)).toContain(build_capability)
  expect(names(true, true)).not.toContain(visual_capability)
  expect(names(true, true)).not.toContain(yes_capability)
})

test('only a root that does not read is told to show as code', () => {
  for (const builds of [false, true]) {
    const told = visual_instructions(builds).join(' ')
    expect(told).toContain('A part that does not read is left out')
    expect(told).toContain('a root that does not read shows as code')
    expect(told).not.toContain('One that does not read shows as code')
  }
})
