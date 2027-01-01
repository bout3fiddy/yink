import { afterEach, beforeEach, expect, test } from 'bun:test'
import { microtasks_drain, VirtualTime } from '../simulation/virtual_time'
import { chat_scope } from './chat_scope'

let time: VirtualTime
const saved = new Map<string, PropertyDescriptor | undefined>()
function provide(values: Record<string, unknown>) {
  for (const [key, value] of Object.entries(values)) {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { value, configurable: true })
  }
}

beforeEach(() => {
  time = new VirtualTime()
  provide({
    fetch: async () => Response.json({ ready: false }),
  })
})
afterEach(() => {
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
  saved.clear()
})

test('a chat closed over another takes what was said in it along', () => {
  const [loud, quiet] = [Array<number>(20).fill(0.6), Array<number>(40).fill(0.01)]
  const board = chat_scope('board', time)
  const board_ear = board.auto_send(null).ear
  const untap_board = board_ear.tap({} as MediaStream, () => true, [...loud])
  const sheet = chat_scope('sheet', time)
  const sheet_ear = sheet.auto_send(null).ear
  const untap_sheet = sheet_ear.tap({} as MediaStream, () => true, [...loud, ...quiet])
  expect(sheet_ear.heard()).toMatchObject({ speaking: false })

  untap_sheet()
  sheet.close()
  expect(sheet_ear.heard()).toBeNull()
  expect(board_ear.heard()).toMatchObject({ speaking: true })

  untap_board()
  board.close()
})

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
  provide({ AudioContext: Context, AudioWorkletNode: Node })
  const board = chat_scope('board', time)
  const board_ear = board.auto_send(null).ear
  const untap_board = board_ear.tap({} as MediaStream, () => true, [])
  const sheet = chat_scope('sheet', time)
  const sheet_ear = sheet.auto_send(null).ear
  const untap_sheet = sheet_ear.tap({} as MediaStream, () => true, [])
  await microtasks_drain()
  const audio = contexts[0]!
  expect(audio.resumes).toBe(1)

  untap_sheet()
  sheet.close()
  audio.state = 'suspended'
  time.advance(100)
  expect(audio.resumes).toBe(2)

  untap_board()
  board.close()
})

test('a chat closed over another leaves the recording underneath heard', () => {
  const levels = Array<number>(20).fill(0.6)
  const board = chat_scope('board', time)
  const board_ear = board.auto_send(null).ear
  const untap_board = board_ear.tap({} as MediaStream, () => true, levels)
  const sheet = chat_scope('sheet', time)
  const sheet_ear = sheet.auto_send(null).ear
  const untap_sheet = sheet_ear.tap({} as MediaStream, () => true, Array<number>(20).fill(0.6))
  expect(sheet_ear.heard()).toMatchObject({ speaking: true })

  untap_sheet()
  sheet.close()
  levels.push(...Array<number>(20).fill(0.6))
  expect(board_ear.heard()).toMatchObject({ speaking: true })

  untap_board()
  board.close()
})

test('a healed microphone keeps what was sent', () => {
  const levels = Array<number>(20).fill(0.6)
  const board = chat_scope('board', time)
  const board_ear = board.auto_send(null).ear
  const untap_lost = board_ear.tap({} as MediaStream, () => true, levels)
  board_ear.forget()
  const sheet = chat_scope('sheet', time)
  const sheet_ear = sheet.auto_send(null).ear
  const untap_sheet = sheet_ear.tap({} as MediaStream, () => true, Array<number>(20).fill(0.6))
  untap_lost()
  const untap_board = board_ear.tap({} as MediaStream, () => true, levels)
  untap_sheet()
  sheet.close()
  expect(board_ear.heard()).toBeNull()

  untap_board()
  board.close()
})

test('a recording begun again under a sheet is heard once the sheet closes', () => {
  const board = chat_scope('board', time)
  const board_ear = board.auto_send(null).ear
  const untap_first = board_ear.tap({} as MediaStream, () => true, Array<number>(20).fill(0.6))
  const sheet = chat_scope('sheet', time)
  const sheet_ear = sheet.auto_send(null).ear
  const untap_sheet = sheet_ear.tap({} as MediaStream, () => true, Array<number>(20).fill(0.6))
  untap_first()
  const levels = Array<number>(20).fill(0.6)
  const untap_board = board_ear.tap({} as MediaStream, () => true, levels)

  untap_sheet()
  sheet.close()
  levels.push(...Array<number>(20).fill(0.6))
  expect(board_ear.heard()).toMatchObject({ speaking: true })

  untap_board()
  board.close()
})


test('the ear does not repost the sound of a sent message after forget', async () => {
  const { ChatEar } = await import('./auto_ear')
  const posted: { taken: boolean; sound: string }[] = []
  let elapsed = 0
  let tick: (() => void) | null = null
  const nodes: { port: { onmessage: null | ((event: { data: Float32Array }) => void) } }[] = []
  const controller = new AbortController()
  class Context {
    state = 'suspended'
    readonly destination = {}
    readonly audioWorklet = { addModule: async () => undefined }
    async resume() {
      this.state = 'running'
    }
    async close() {
      this.state = 'closed'
    }
    createGain = () => ({ gain: { value: 1 }, connect: () => undefined })
    createMediaStreamSource = () => ({ connect: (node: unknown) => node })
  }
  class Node {
    readonly port = { onmessage: null as null | ((event: { data: Float32Array }) => void) }
    constructor() {
      nodes.push(this)
    }
    connect = (node: unknown) => node
  }
  provide({
    AudioContext: Context,
    AudioWorkletNode: Node,
    fetch: async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { taken?: boolean; sound?: string }
      posted.push({ taken: body.taken === true, sound: body.sound ?? '' })
      return new Response('{}', { status: 503 })
    },
  })
  const host = {
    session: 'default',
    signal: () => controller.signal,
    elapsed_ms: () => elapsed,
    every: (_ms: number, run: () => void) => {
      tick = run
      return () => void (tick = null)
    },
  }
  const ear = new ChatEar(host)
  const sound = (value: number) => nodes.at(-1)?.port.onmessage?.({ data: Float32Array.of(value) })
  const advance = async (ms: number) => {
    elapsed += ms
    tick?.()
    await microtasks_drain()
  }
  ear.start()
  await microtasks_drain()
  ear.tap({} as MediaStream, () => true, [])
  await microtasks_drain()
  sound(1)
  await advance(100)
  expect(posted.filter((one) => one.sound !== '')).toEqual([])

  ear.forget()
  const after = posted.length
  await advance(2000)
  expect(posted.slice(after).filter((one) => one.sound !== '')).toEqual([])

  sound(2)
  await advance(100)
  expect(posted.slice(after).filter((one) => one.sound !== '')).toHaveLength(1)
  ear.pause()
})
