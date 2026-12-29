import { expect, test } from 'bun:test'
import { atom, TLDOCUMENT_ID, type Editor } from 'tldraw'
import { loadings } from './board_loading'
import { NativeViewChoice } from './native_view_choice'

const controls = [
  {
    id: 'season',
    kind: 'choice',
    label: 'Season',
    options: [
      { value: 'summer', label: 'Summer' },
      { value: 'winter', label: 'Winter' },
    ],
  },
]

const document_record = {
  id: TLDOCUMENT_ID,
  typeName: 'document',
  meta: { view_controls: controls },
}

function made(whole_initial: boolean) {
  const store = { get: () => document_record }
  const whole = atom('whole', whole_initial)
  let finishes = 0
  loadings.set(store as never, {
    whole,
    front: () => null,
    finish: () => {
      finishes += 1
    },
  })
  const editor = { store } as unknown as Editor
  return { editor, whole, finishes: () => finishes }
}

test('a view choice waits until the whole board is stored', async () => {
  const { editor, whole, finishes } = made(false)
  const views = new NativeViewChoice()
  expect(views.choose(editor, 'season', 'winter')).toBe(true)
  expect(finishes()).toBe(1)
  expect(views.effect(editor)?.state.season).toBe('summer')
  expect(views.choose(editor, 'season', 'summer')).toBe(true)
  expect(views.choose(editor, 'season', 'winter')).toBe(true)
  expect(finishes()).toBe(3)
  expect(views.effect(editor)?.state.season).toBe('summer')
  whole.set(true)
  for (let i = 0; i < 5; i++) await Promise.resolve()
  expect(views.effect(editor)?.state.season).toBe('winter')

  const settled = made(true)
  const ready = new NativeViewChoice()
  expect(ready.choose(settled.editor, 'season', 'winter')).toBe(true)
  expect(ready.effect(settled.editor)?.state.season).toBe('winter')
})
