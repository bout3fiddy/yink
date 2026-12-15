import { expect, test } from 'bun:test'
import { atom, type TLStore } from 'tldraw'
import { after_arrival, loadings } from './board_loading'

for (const leave of [true, false]) {
  test('a scheduled turn rechecks the board' + (leave ? ' after leaving' : ''), async () => {
    const store = {} as TLStore
    const whole = atom('ready', false)
    let visits = 0
    loadings.set(store, { whole, front: () => null, finish: () => whole.set(true) })
    const cancel = after_arrival(store, () => visits++)
    expect(visits).toBe(0)
    whole.set(false)
    await Promise.resolve()
    expect(visits).toBe(0)
    whole.set(true)
    if (leave) cancel()
    await Promise.resolve()
    whole.set(false)
    whole.set(true)
    await Promise.resolve()
    expect(visits).toBe(leave ? 0 : 1)
    cancel()
    after_arrival(store, () => visits++)
    expect(visits).toBe(leave ? 1 : 2)
  })
}
