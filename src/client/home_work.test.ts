import { expect, test } from 'bun:test'
import { press_opens } from './home_work'

test('a second finger does not choose what the first finger opens', () => {
  const opened: string[] = []
  const first = press_opens(() => opened.push('first'))
  const second = press_opens(() => opened.push('second'))
  first.onPointerDown({ pointerId: 1, button: 0, isPrimary: true } as never)
  second.onPointerDown({ pointerId: 2, button: 0, isPrimary: false } as never)
  first.onClick({ detail: 1 } as never)
  expect(opened).toEqual(['first'])

  second.onPointerDown({ pointerId: 3, button: 2, isPrimary: true } as never)
  first.onClick({ detail: 1 } as never)
  expect(opened).toEqual(['first', 'first'])
})
