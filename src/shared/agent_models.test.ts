import { expect, test } from 'bun:test'
import { thinker_about_max, thinker_name_max, thinkers_checked } from './agent_models'

const read_thinkers = (name: string, about: string) =>
  thinkers_checked(
    { Agent: { chosen: 'fast', models: [{ id: 'fast', name, about }] } },
    4,
  )

test('what a page reads of an offered model carries no hidden marks', () => {
  expect(read_thinkers('Fast', 'Quick answers')).not.toBeNull()
  expect(read_thinkers('a'.repeat(thinker_name_max), '')).not.toBeNull()
  expect(read_thinkers('Fast', 'b'.repeat(thinker_about_max))).not.toBeNull()
  expect(read_thinkers('a'.repeat(thinker_name_max + 1), '')).toBeNull()
  expect(read_thinkers('Fast', 'b'.repeat(thinker_about_max + 1))).toBeNull()

  const hidden = /[\x00-\x1f\x7f-\x9f\p{Bidi_Control}\u{e0000}-\u{e007f}\p{Cs}]/u
  for (const mark of ['؜', '‎', '‮', '⁦', '\u{e0041}', '\x1b', '\ud800']) {
    expect(hidden.test(mark)).toBe(true)
    expect(read_thinkers(`Fast${mark}model`, 'Quick')).toBeNull()
    expect(read_thinkers('Fast', `Quick${mark} answers`)).toBeNull()
    expect(read_thinkers(mark, 'Quick')).toBeNull()
  }
})
