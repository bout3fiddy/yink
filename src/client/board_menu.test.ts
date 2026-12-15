import { expect, test } from 'bun:test'
import { menu_offer } from './board_menu'

test('two mounts offering the same action can leave independently', () => {
  const item = { icon: null, label: 'Invite', run: () => {}, disabled: false }
  const first = menu_offer([item])
  const second = menu_offer([item])
  const both = second.add(first.add([]))
  expect(both).toHaveLength(2)
  const remaining = first.remove(both)
  expect(remaining).toEqual([item])
  expect(first.remove(remaining)).toEqual([item])
  expect(second.remove(remaining)).toEqual([])
})
