import { describe, expect, test } from 'bun:test'
import {
  hearing_checked,
  hearing_none,
  hearing_tick,
  unheard_ticks_max,
  type Hearing,
} from './voice_heard'

// Ticks of a context that hears the same each time, and the ticks at which a check began.
function ticks(from: Hearing, count: number, loudest: number | null, hidden = false) {
  let hearing = from
  const checks: number[] = []

  for (let at = 1; at <= count; at++) {
    const next = hearing_tick(hearing, loudest, hidden)
    hearing = next.hearing

    if (next.check) checks.push(at)
  }

  return { hearing, checks }
}

describe('a meter whose sound context hears nothing', () => {
  test('asks the recorder alone after two seconds, one check at a time', () => {
    const deaf = ticks(hearing_none, 3 * unheard_ticks_max, 0)
    expect(deaf.checks).toEqual([unheard_ticks_max])
    expect(deaf.hearing.checking).toBe(true)
    expect(deaf.hearing.silent).toBe(false)
    expect(ticks(hearing_none, 3 * unheard_ticks_max, null).checks).toEqual([unheard_ticks_max])
  })

  // 2026-12-13: asked once, a first check made while an iPad's microphone was still waking told
  // the person, for the rest of a recording that was working, that it gave no sound.
  test('asks again two seconds after a check that heard nothing, until one hears', () => {
    const first = ticks(hearing_none, unheard_ticks_max, 0)
    const half = unheard_ticks_max / 2
    const back = ticks(first.hearing, half, 0)
    const silent = hearing_checked(back.hearing, false)
    expect(silent).toEqual({ unheard: half, checking: false, silent: true })

    const again = ticks(silent, unheard_ticks_max, 0)
    expect(again.checks).toEqual([half])
    expect(again.hearing.silent).toBe(true)

    const heard = hearing_checked(again.hearing, true)
    expect(heard.silent).toBe(false)
    expect(heard.checking).toBe(false)
  })

  test('starts no check while one is out, however long it takes', () => {
    const first = ticks(hearing_none, unheard_ticks_max, 0)
    expect(ticks(first.hearing, 10 * unheard_ticks_max, 0).checks).toEqual([])
    const back = hearing_checked(ticks(first.hearing, 10 * unheard_ticks_max, 0).hearing, false)
    expect(ticks(back, 1, 0).checks).toEqual([1])
  })

  test('asks nothing while the page is hidden', () => {
    expect(ticks(hearing_none, 5 * unheard_ticks_max, 0, true).checks).toEqual([])
  })
})

describe('a meter whose sound context hears', () => {
  test('is not silent, checks nothing, and lets a check that is out come back', () => {
    const first = ticks(hearing_none, unheard_ticks_max, 0)
    const silent = hearing_checked(ticks(first.hearing, 5, 0).hearing, false)
    expect(silent.silent).toBe(true)

    const heard = ticks(silent, 1, 0.3).hearing
    expect(heard).toEqual(hearing_none)
    expect(ticks(heard, 10 * unheard_ticks_max, 0.3).checks).toEqual([])

    // Heard by the context while a check was out: the check, however it went, is not silence,
    // and no second check starts beside it.
    const out = ticks(hearing_none, unheard_ticks_max, 0).hearing
    const during = ticks(out, 1, 0.3).hearing
    expect(during.checking).toBe(true)
    expect(hearing_checked(during, false).silent).toBe(false)
  })

  test('a check that comes back unasked is a fault', () => {
    expect(() => hearing_checked(hearing_none, true)).toThrow()
    expect(() => hearing_tick(hearing_none, -1, false)).toThrow()
  })
})
