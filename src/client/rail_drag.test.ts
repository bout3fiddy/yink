import { expect, jest, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Filing } from '../shared/board_project'
import { use_rail_drag, type Drag } from './rail_drag'
import { browser_install } from './todo_sheet.test'
const a = 'a'.repeat(16); const c = 'c'.repeat(16); const added = 'd'.repeat(16)
const base: Filing = { projects: [], loose: [a, c] }; let live = base
const pointer = (type: string, y: number, target: any) => {
  const event = new Event(type)
  Object.defineProperties(event, { target: { value: target }, button: { value: 0 },
    isPrimary: { value: true }, pointerId: { value: 1 }, clientX: { value: 10 },
    clientY: { value: y } })
  return event
}
test('a held row latches beside a row added during the hold', async () => {
  jest.useFakeTimers()
  const env = browser_install()
  const frames = new Map<number, FrameRequestCallback>()
  let next = 1; const win = window as any
  win.requestAnimationFrame = (cb: FrameRequestCallback) => (frames.set(next, cb), next++)
  win.cancelAnimationFrame = (id: number) => void frames.delete(id)
  const rows: any[] = []
  const box = { top: 0, bottom: 1000, left: 0, right: 100, width: 100, height: 1000 }
  const nav = Object.assign(new EventTarget(), {
    setPointerCapture() {}, hasPointerCapture: () => false, releasePointerCapture() {},
    querySelectorAll: () => rows, contains: () => true,
    getBoundingClientRect: () => box,
    clientTop: 0, scrollTop: 0,
  }) as unknown as HTMLElement
  const row = (id: string, top: number) => {
    const el = env.doc.createElement('LI')
    Object.defineProperties(el, { dataset: { value: { board: id } },
      closest: { value: () => null }, offsetTop: { value: top },
      offsetHeight: { value: 40 }, offsetParent: { value: nav } })
    rows.push(el)
  }
  row(a, 0); row(c, 40)
  let drag: Drag | null = null; let placed: Filing | null = null
  const reconcile = (shown: Filing): Filing => ({
    projects: shown.projects,
    loose: shown.loose.includes(added) ? shown.loose : [...shown.loose, added],
  })
  const wiring = {
    get filing() { return live }, stand: null, folded: () => false, unfold() {}, rise() {},
    place: (_held: any, _from: any, _to: any, nextFiling: Filing) => { placed = nextFiling },
    menu() {}, reconcile,
  } as any
  function Harness() {
    drag = use_rail_drag(nav, wiring)
    return null
  }
  const holder = env.doc.createElement('DIV'); env.doc.body.appendChild(holder)
  const root = createRoot(holder as unknown as Element); const flush = async () => {
    let failure: unknown = null
    await act(async () => {
      const jobs = [...frames.values()]; frames.clear()
      for (const job of jobs) { try { job(0) } catch (error) { failure = error } }
    })
    return failure
  }
  try {
    await act(async () => root.render(createElement(Harness)))
    const target = { closest: (s: string) => s === '.rail__link' ? target
      : s === '[data-board]' ? { dataset: { board: a } } : null }
    nav.dispatchEvent(pointer('pointerdown', 20, target))
    await act(async () => { jest.advanceTimersByTime(350) })
    expect(drag).not.toBeNull()
    live = reconcile(base)
    row(added, 80)
    nav.dispatchEvent(pointer('pointermove', 90, nav)); expect(await flush()).toBeNull()
    nav.dispatchEvent(pointer('pointermove', 110, nav)); expect(await flush()).toBeNull()
    nav.dispatchEvent(pointer('pointermove', 70, nav)); expect(await flush()).toBeNull()
    await act(async () => { nav.dispatchEvent(pointer('pointerup', 0, nav)) })
    expect(placed).not.toBeNull(); expect(placed!.loose).toEqual([c, a, added])
  } finally {
    try { await act(async () => root.unmount()) } catch {}
    env.restore(); jest.useRealTimers()
  }
})
test('a lost lift does not stop the next press from moving a row', async () => {
  jest.useFakeTimers()
  const env = browser_install()
  Object.defineProperty(globalThis, 'HTMLVideoElement', { configurable: true, value: class {} })
  const frames = new Map<number, FrameRequestCallback>()
  let next = 1; const win = window as any
  win.requestAnimationFrame = (cb: FrameRequestCallback) => (frames.set(next, cb), next++)
  win.cancelAnimationFrame = (id: number) => void frames.delete(id)
  const rows: any[] = []
  const box = { top: 0, bottom: 1000, left: 0, right: 100, width: 100, height: 1000 }
  const nav = Object.assign(new EventTarget(), {
    setPointerCapture() {}, hasPointerCapture: () => false, releasePointerCapture() {},
    querySelectorAll: () => rows, contains: () => true, clientTop: 0, scrollTop: 0,
    getBoundingClientRect: () => box,
  }) as unknown as HTMLElement
  const row = (id: string, top: number) => {
    const el = env.doc.createElement('LI')
    Object.defineProperties(el, { dataset: { value: { board: id } },
      closest: { value: () => null }, offsetTop: { value: top },
      offsetHeight: { value: 40 }, offsetParent: { value: nav } })
    rows.push(el)
  }
  row(a, 0); row(c, 40)
  let drag: Drag | null = null; let placed: Filing | null = null
  const wiring = {
    filing: base, stand: null, folded: () => false, unfold() {}, rise() {},
    place: (_held: any, _from: any, _to: any, nextFiling: Filing) => { placed = nextFiling },
    menu() {},
  } as any
  function Harness() { drag = use_rail_drag(nav, wiring); return null }
  const holder = env.doc.createElement('DIV'); env.doc.body.appendChild(holder)
  const root = createRoot(holder as unknown as Element)
  const pointer = (type: string, id: number, y: number, target: any) => {
    const event = new Event(type)
    Object.defineProperties(event, { target: { value: target }, button: { value: 0 },
      isPrimary: { value: true }, pointerId: { value: id }, clientX: { value: 10 },
      clientY: { value: y } })
    return event
  }
  const press = async (id: number, y: number, target: any) => {
    win.dispatchEvent(pointer('pointerdown', id, y, win))
    nav.dispatchEvent(pointer('pointerdown', id, y, target))
    await act(async () => { jest.advanceTimersByTime(350) })
  }
  const aim = (id: string): any => {
    const target = { closest: (s: string) => s === '.rail__link' ? target
      : s === '[data-board]' ? { dataset: { board: id } } : null }
    return target
  }
  try {
    await act(async () => root.render(createElement(Harness)))
    await press(1, 20, aim(a))
    expect(drag).not.toBeNull()
    expect(drag!.held).toEqual({ kind: 'board', id: a })
    await act(async () => { env.doc.dispatchEvent(new Event('visibilitychange')) })
    await press(2, 60, aim(c))
    expect(drag!.held).toEqual({ kind: 'board', id: c })
    nav.dispatchEvent(pointer('pointermove', 2, 10, nav))
    await act(async () => {
      const jobs = [...frames.values()]; frames.clear(); for (const job of jobs) job(0)
    })
    await act(async () => { nav.dispatchEvent(pointer('pointerup', 2, 10, nav)) })
    expect(placed).not.toBeNull()
    expect(placed!.loose).toEqual([c, a])
  } finally {
    try { await act(async () => root.unmount()) } catch {}
    Reflect.deleteProperty(globalThis, 'HTMLVideoElement')
    env.restore(); jest.useRealTimers()
  }
})
test('a hold on a row removed before it lifts quietly clears the press', async () => {
  jest.useFakeTimers()
  const env = browser_install()
  const p = 'p'.repeat(16)
  const box = { top: 0, bottom: 1000, left: 0, right: 100, width: 100, height: 1000 }
  const nav = Object.assign(new EventTarget(), {
    setPointerCapture() {}, hasPointerCapture: () => false, releasePointerCapture() {},
    querySelectorAll: () => [], contains: () => true, clientTop: 0, scrollTop: 0,
    getBoundingClientRect: () => box,
  }) as unknown as HTMLElement
  const with_project: Filing = {
    projects: [{ id: p, name: 'P', created_at_ms: 0, boards: [] }],
    loose: [a],
  }
  let current = with_project
  const wiring = {
    get filing() { return current }, stand: null, folded: () => false, unfold() {}, rise() {},
    place() {}, menu() {},
  } as any
  let drag: Drag | null = null
  function Harness() { drag = use_rail_drag(nav, wiring); return null }
  const holder = env.doc.createElement('DIV'); env.doc.body.appendChild(holder)
  const root = createRoot(holder as unknown as Element)
  const aim = (selector: string, value: string): any => {
    const target = { closest: (s: string) => s === selector ? target
      : s === (selector === '.rail__link' ? '[data-board]' : '[data-project]')
        ? { dataset: selector === '.rail__link' ? { board: value } : { project: value } } : null }
    return target
  }
  try {
    await act(async () => root.render(createElement(Harness)))
    nav.dispatchEvent(pointer('pointerdown', 20, aim('.rail__link', a)))
    await act(async () => { current = { ...with_project, loose: [c] } })
    await act(async () => { jest.advanceTimersByTime(350) })
    expect(drag).toBeNull()
    nav.dispatchEvent(pointer('pointerdown', 20, aim('.rail__project-open', p)))
    await act(async () => { current = { projects: [], loose: [c] } })
    await act(async () => { jest.advanceTimersByTime(350) })
    expect(drag).toBeNull()
  } finally {
    try { await act(async () => root.unmount()) } catch {}
    env.restore(); jest.useRealTimers()
  }
})

test('a held row released without dragging stays put and opens its menu', async () => {
  jest.useFakeTimers()
  const env = browser_install()
  const frames = new Map<number, FrameRequestCallback>()
  let next = 1
  const win = window as any
  win.requestAnimationFrame = (cb: FrameRequestCallback) => (frames.set(next, cb), next++)
  win.cancelAnimationFrame = (id: number) => void frames.delete(id)
  const rows: any[] = []
  const tops: Record<string, number> = { [a]: 0, [added]: 88, [c]: 128 }
  const box = { top: 0, bottom: 1000, left: 0, right: 100, width: 100, height: 1000 }
  const nav = Object.assign(new EventTarget(), {
    setPointerCapture() {}, hasPointerCapture: () => false, releasePointerCapture() {},
    querySelectorAll: () => rows, contains: () => true,
    getBoundingClientRect: () => box,
    clientTop: 0, scrollTop: 0,
  }) as unknown as HTMLElement
  const row = (id: string) => {
    const el = env.doc.createElement('LI')
    Object.defineProperties(el, {
      dataset: { value: { board: id } },
      closest: { value: () => null },
      offsetTop: { get: () => tops[id] ?? 0 },
      offsetHeight: { value: 40 },
      offsetParent: { value: nav },
    })
    rows.push(el)
  }
  row(a); row(added); row(c)
  const initial: Filing = { projects: [], loose: [a, added, c] }
  let placed: Filing | null = null
  const menus: any[] = []
  let drag: Drag | null = null
  const wiring = {
    filing: initial, stand: null, folded: () => false, unfold() {}, rise() {},
    place: (_held: any, _from: any, _to: any, nextFiling: Filing) => { placed = nextFiling },
    menu: (held: any) => menus.push(held),
  } as any
  function Harness() {
    drag = use_rail_drag(nav, wiring)
    return null
  }
  const holder = env.doc.createElement('DIV')
  env.doc.body.appendChild(holder)
  const root = createRoot(holder as unknown as Element)
  const flush = async () => {
    await act(async () => {
      const jobs = [...frames.values()]
      frames.clear()
      for (const job of jobs) job(0)
    })
  }
  try {
    await act(async () => root.render(createElement(Harness)))
    const target = { closest: (s: string) => s === '.rail__link' ? target
      : s === '[data-board]' ? { dataset: { board: added } } : null }
    nav.dispatchEvent(pointer('pointerdown', 118, target))
    tops[a] = 0; tops[added] = 40; tops[c] = 80
    await act(async () => { jest.advanceTimersByTime(350) })
    await flush()
    expect(drag).not.toBeNull()
    await act(async () => { nav.dispatchEvent(pointer('pointerup', 118, nav)) })
    expect(placed).toBeNull()
    expect(menus).toEqual([null, { kind: 'board', id: added }])
  } finally {
    try { await act(async () => root.unmount()) } catch {}
    env.restore()
    jest.useRealTimers()
  }
})

test('a cancelled other pointer leaves the held row to open its menu', async () => {
  jest.useFakeTimers()
  const env = browser_install()
  const nav = Object.assign(new EventTarget(), {
    setPointerCapture() {}, hasPointerCapture: () => false, releasePointerCapture() {},
    querySelectorAll: () => [], contains: () => true, clientTop: 0, scrollTop: 0,
    getBoundingClientRect: () => ({
      top: 0, bottom: 1000, left: 0, right: 100, width: 100, height: 1000,
    }),
  }) as unknown as HTMLElement
  const menus: any[] = []
  let drag: Drag | null = null
  const wiring = {
    filing: base, stand: null, folded: () => false, unfold() {}, rise() {},
    place() {}, menu: (held: any) => menus.push(held),
  } as any
  function Harness() {
    drag = use_rail_drag(nav, wiring)
    return null
  }
  const holder = env.doc.createElement('DIV')
  env.doc.body.appendChild(holder)
  const root = createRoot(holder as unknown as Element)
  const event = (type: string, id: number, y: number, target: any) => {
    const e = new Event(type)
    Object.defineProperties(e, {
      target: { value: target }, button: { value: 0 }, isPrimary: { value: id === 1 },
      pointerId: { value: id }, clientX: { value: 10 }, clientY: { value: y },
    })
    return e
  }
  const target: any = {
    closest: (s: string) => s === '.rail__link' ? target
      : s === '[data-board]' ? { dataset: { board: a } } : null,
  }
  try {
    await act(async () => root.render(createElement(Harness)))
    await act(async () => { nav.dispatchEvent(event('pointerdown', 1, 20, target)) })
    await act(async () => { jest.advanceTimersByTime(350) })
    expect(drag).not.toBeNull()
    await act(async () => { nav.dispatchEvent(event('pointercancel', 2, 20, nav)) })
    await act(async () => { nav.dispatchEvent(event('pointerup', 1, 20, nav)) })
    expect(menus).toEqual([null, { kind: 'board', id: a }])
  } finally {
    try { await act(async () => root.unmount()) } catch {}
    env.restore()
    jest.useRealTimers()
  }
})
