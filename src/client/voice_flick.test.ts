import { expect, test } from 'bun:test'
import { button_at, flicked } from './voice_flick'
import { spoken_text } from './chat_voice'

test('a pull records when it went far enough, or was flicked', () => {
  expect(flicked(-44, 0)).toBe(true)
  expect(flicked(-43, 0)).toBe(false)
  expect(flicked(-12, -0.3)).toBe(true)
  // Too short to be meant, or going back the way it came.
  expect(flicked(-11, -3)).toBe(false)
  expect(flicked(-30, 0.8)).toBe(false)
  expect(flicked(60, 2)).toBe(false)
})

test('past either end the button gives less and less, and lies flatter against it', () => {
  expect(button_at(-120, 240)).toEqual({ x: -120, flat: 0 })
  const [near, far] = [button_at(-250, 240), button_at(-400, 240)]
  expect(near.x).toBeLessThan(-240)
  expect(far.x).toBeLessThan(near.x)
  expect(far.x).toBeGreaterThan(-252)
  expect(far.flat).toBeGreaterThan(near.flat)
  expect(button_at(400, 240).x).toBeLessThan(12)
})

test('how long it has been is said in minutes and seconds', () => {
  expect([0, 9.9, 60, 119.6].map(spoken_text)).toEqual(['0:00', '0:09', '1:00', '1:59'])
})

test('reduced motion: lifting a hold settles the button and announces home', async () => {
  const names = [
    'document',
    'getComputedStyle',
    'HTMLElement',
    'requestAnimationFrame',
    'cancelAnimationFrame',
  ] as const
  const prior = names.map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { documentElement: {} },
  })
  Object.defineProperty(globalThis, 'getComputedStyle', {
    configurable: true,
    value: () => ({ getPropertyValue: () => '0ms' }),
  })
  Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class {} })
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: () => 0,
  })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: () => {},
  })
  try {
    const { Flick } = await import('./voice_flick')
    const flick = new Flick({
      button: { current: { removeAttribute() {} } },
      pill: { current: null },
    } as never)
    let rested = 0
    flick.rested = () => {
      rested++
    }
    flick.down({ pointerId: 1, clientX: 300, timeStamp: 0 } as never)
    flick.sure()
    flick.held()
    const before = rested
    flick.up({ pointerId: 1, clientX: 300, timeStamp: 400 } as never)
    flick.go_home()
    expect({ size: flick.size.at, peek: flick.peek.at, announced: rested > before }).toEqual({
      size: 1,
      peek: 0,
      announced: true,
    })
  } finally {
    for (const [name, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})

const doc = Object.assign(new EventTarget(), { documentElement: {} })
class StubNode extends EventTarget {
  nodeType = 1
  nodeName = 'DIV'
  tagName = 'DIV'
  ownerDocument = doc
  style = { setProperty() {}, removeProperty() {} }
  setPointerCapture() {}
}

test('a press dropped while the button is off cannot record after it returns', async () => {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { use_voice_flick } = await import('./voice_flick')
  type Fired = Record<string, ((event: never) => void) | undefined>
  const prior: [string, PropertyDescriptor | undefined][] = []
  const write = (name: string, value: unknown) => {
    prior.push([name, Object.getOwnPropertyDescriptor(globalThis, name)])
    Object.defineProperty(globalThis, name, { configurable: true, value })
  }
  write('document', doc)
  write('getComputedStyle', () => ({ getPropertyValue: () => '0ms' }))
  write('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }))
  write('navigator', { vibrate() {} })
  write('requestAnimationFrame', () => 0)
  write('cancelAnimationFrame', () => {})
  write('IS_REACT_ACT_ENVIRONMENT', true)
  const open = { recording: 0 }
  let hook!: ReturnType<typeof use_voice_flick>
  function Harness({ on }: { on: boolean }) {
    hook = use_voice_flick({
      holdable: on,
      pill: { current: null },
      sounding: false,
      locked: false,
      sounds: () => open.recording > 0,
      hold: () => { open.recording = 1 },
      lock() {},
      release: () => { open.recording = 0 },
      away_set() {},
    } as never)
    return null
  }
  const root = createRoot(new StubNode() as unknown as Element)
  const shown = (on: boolean) =>
    act(async () => {
      root.render(createElement(Harness, { on }))
      await new Promise((resolve) => setTimeout(resolve, 0))
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve()
    })
  const told = (kind: string, pointerId: number, clientX: number, timeStamp: number) => {
    const props = hook.props({}) as never as Fired
    props[`onPointer${kind}`]?.({
      type: `pointer${kind}`, pointerId, clientX, timeStamp, button: 0, isPrimary: true,
      currentTarget: new StubNode(),
    } as never)
  }
  try {
    await shown(true)
    told('Down', 1, 300, 0)
    told('Move', 1, 220, 30)
    // The link breaks and comes back while the finger is still down: its lift is late.
    await shown(false)
    await shown(true)
    told('Up', 1, 220, 60)
    expect(open.recording).toBe(0)
    told('Down', 2, 300, 100)
    told('Move', 2, 220, 130)
    told('Up', 2, 220, 160)
    expect(open.recording).toBe(1)
  } finally {
    await act(async () => root.unmount())
    for (const [name, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})

test('an abandoned press cannot tap when the button returns', async () => {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { VoiceButton } = await import('./chat_voice')
  const prior: [string, PropertyDescriptor | undefined][] = []
  const write = (name: string, value: unknown) => {
    prior.push([name, Object.getOwnPropertyDescriptor(globalThis, name)])
    Object.defineProperty(globalThis, name, { configurable: true, value })
  }
  write('document', doc)
  write('getComputedStyle', () => ({ getPropertyValue: () => '0ms' }))
  write('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }))
  write('navigator', { vibrate() {} })
  write('requestAnimationFrame', () => 0)
  write('cancelAnimationFrame', () => {})
  write('IS_REACT_ACT_ENVIRONMENT', true)
  const state = { on: true, sounding: false, presses: 0 }
  const voice = {
    get holdable() { return state.on },
    get blocked() { return !state.on },
    get sounding() { return state.sounding },
    raw: false, phase: 'idle', open: false, flicks: true, locked: false, away: false,
    pill: { current: null }, primed: {}, sounds: () => state.sounding,
    hold() {}, lock() {}, release() {}, away_set() {}, discard() {},
    press: () => { state.presses += 1 },
  }
  let button: { props: Record<string, (event: never) => void> } | null = null
  function Harness() {
    button = VoiceButton({ voice: voice as never }) as never
    return null
  }
  const root = createRoot(new StubNode() as unknown as Element)
  const render = () => act(async () => {
    root.render(createElement(Harness))
    await Promise.resolve()
  })
  const fire = (kind: string, pointerId: number) => {
    button!.props[`onPointer${kind}`]?.({
      type: `pointer${kind}`, pointerId, clientX: 300, clientY: 0, timeStamp: 40,
      button: 0, isPrimary: true, currentTarget: new StubNode(),
    } as never)
  }
  try {
    await render()
    fire('Down', 1)
    state.on = false
    await render()
    state.on = true
    await render()
    fire('Up', 1)
    button!.props.onClick!({ detail: 1 } as never)
    expect(state.presses).toBe(0)
    fire('Down', 2)
    fire('Up', 2)
    button!.props.onClick!({ detail: 1 } as never)
    expect(state.presses).toBe(1)
  } finally {
    await act(async () => root.unmount())
    for (const [name, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})
