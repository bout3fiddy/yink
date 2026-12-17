import { afterEach, beforeEach, expect, test } from 'bun:test'
import { ear } from './auto_ear'

const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
beforeEach(() => {
  const window = { setInterval: () => 1, clearInterval: () => undefined }
  Object.defineProperty(globalThis, 'window', { value: window, configurable: true })
})
afterEach(() => {
  if (before) Object.defineProperty(globalThis, 'window', before)
  else Reflect.deleteProperty(globalThis, 'window')
})

// A sheet opened over a board and closed again: what was said in it is not the board's to send.
test('a chat closed over another takes what was said in it along', () => {
  const [loud, quiet] = [Array<number>(20).fill(0.6), Array<number>(40).fill(0.01)]
  const shut_board = ear.open('board')
  const untap_board = ear.tap({} as MediaStream, () => true, [...loud])
  const shut_sheet = ear.open('sheet')
  const untap_sheet = ear.tap({} as MediaStream, () => true, [...loud, ...quiet])
  expect(ear.heard()).toMatchObject({ speaking: false })

  untap_sheet()
  shut_sheet()
  expect(ear.heard()).toBeNull()

  untap_board()
  shut_board()
})

// Safari may suspend the sound of a page sent to the back. Each microphone still tapped is woken.
test('a chat closed over another leaves the one underneath able to wake its sound', async () => {
  const contexts: { state: string; resumes: number }[] = []
  class Context {
    state = 'suspended'
    resumes = 0
    readonly destination = {}
    readonly audioWorklet = { addModule: async () => undefined }
    constructor() {
      contexts.push(this)
    }
    async resume() {
      this.resumes += 1
      this.state = 'running'
    }
    async close() {
      this.state = 'closed'
    }
    createGain = () => ({ gain: { value: 1 }, connect: () => undefined })
    createMediaStreamSource = () => ({ connect: (node: unknown) => node })
  }
  class Node {
    readonly port = { onmessage: null }
    connect = (node: unknown) => node
  }
  let tick = () => undefined as unknown
  const window = {
    setInterval: (run: () => void) => ((tick = run), 1),
    clearInterval: () => undefined,
  }
  const saved = ['window', 'AudioContext', 'AudioWorkletNode'].map((key) =>
    [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  const given = { window, AudioContext: Context, AudioWorkletNode: Node }
  for (const [key, value] of Object.entries(given)) {
    Object.defineProperty(globalThis, key, { value, configurable: true })
  }
  try {
    const shut_board = ear.open('board')
    const untap_board = ear.tap({} as MediaStream, () => true, [])
    const shut_sheet = ear.open('sheet')
    const untap_sheet = ear.tap({} as MediaStream, () => true, [])
    await Bun.sleep(0)
    const board = contexts[0]!
    expect(board.resumes).toBe(1)

    untap_sheet()
    shut_sheet()
    board.state = 'suspended'
    tick()
    expect(board.resumes).toBe(2)

    untap_board()
    shut_board()
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

// A board's recording goes on under a sheet's. Closed, the sheet leaves the board hearing its own
// microphone again, not the sheet's finished loudness (Ear's Audible).
test('a chat closed over another leaves the recording underneath heard', () => {
  const board = Array<number>(20).fill(0.6)
  const shut_board = ear.open('board')
  const untap_board = ear.tap({} as MediaStream, () => true, board)
  const shut_sheet = ear.open('sheet')
  const untap_sheet = ear.tap({} as MediaStream, () => true, Array<number>(20).fill(0.6))
  expect(ear.heard()).toMatchObject({ speaking: true })

  untap_sheet()
  shut_sheet()
  board.push(...Array<number>(20).fill(0.6))
  expect(ear.heard()).toMatchObject({ speaking: true })

  untap_board()
  shut_board()
})

// A microphone healed in the place of another, also under a sheet, goes on where it was: what
// was already sent is not heard again.
test('a healed microphone keeps what was sent', () => {
  const board = Array<number>(20).fill(0.6)
  const shut_board = ear.open('board')
  const untap_lost = ear.tap({} as MediaStream, () => true, board)
  const shut_sheet = ear.open('sheet')
  const untap_sheet = ear.tap({} as MediaStream, () => true, Array<number>(20).fill(0.6))
  untap_lost()
  const untap_board = ear.tap({} as MediaStream, () => true, board)
  untap_sheet()
  shut_sheet()
  expect(ear.heard()).toBeNull()

  untap_board()
  shut_board()
})
