import { tlenv } from 'tldraw'
import { assert } from '../shared/assert'
import { blob_worker_start } from './canvas_blob_worker'
import { hidden_frame_interval_ms, hidden_frames_count_max } from '../shared/constants'

type Wake = { by: 'worker' | 'page'; id: number }

type Frame = {
  callback: FrameRequestCallback
  wake: Wake | null
}

const hidden_timeouts_count_max = 10_000

const clock_source = 'onmessage = (e) => setTimeout(() => postMessage(e.data[0]), e.data[1])'

type Clock = {
  timeout_set: (run: () => void, wait_ms: number) => number
  timeout_clear: (id: number) => boolean
}

const hidden_timeout_id_first = 2 ** 30

function clock_start(): Clock {
  const source = new Blob([clock_source], { type: 'text/javascript' })
  const worker = new Worker(URL.createObjectURL(source))
  const waiting = new Map<number, () => void>()
  let id_last = 0

  worker.onmessage = (event: MessageEvent<number>) => {
    const run = waiting.get(event.data)

    if (run === undefined) return

    waiting.delete(event.data)
    run()
  }

  return {
    timeout_set: (run, wait_ms) => {
      assert(waiting.size < hidden_timeouts_count_max, 'waiting timeouts are bounded')
      assert(wait_ms >= 0, 'a wait is never negative')
      id_last += 1
      waiting.set(id_last, run)
      worker.postMessage([id_last, wait_ms])
      return id_last
    },
    timeout_clear: (id) => waiting.delete(id),
  }
}

export function hidden_frames_install(): void {
  assert(typeof window.requestAnimationFrame === 'function', 'the page has animation frames')
  const frame_request_real = window.requestAnimationFrame.bind(window)
  const frame_cancel_real = window.cancelAnimationFrame.bind(window)
  const clock = clock_start()
  const frames = new Map<number, Frame>()
  let id_last = 0

  const frame_run = (id: number, time_ms: number): void => {
    const frame = frames.get(id)
    if (frame === undefined) return
    frames.delete(id)
    frame.callback(time_ms)
  }

  const frame_unschedule = (frame: Frame): void => {
    const { wake } = frame
    frame.wake = null
    if (wake?.by === 'page') frame_cancel_real(wake.id)
    if (wake?.by === 'worker') clock.timeout_clear(wake.id)
  }

  const frame_schedule = (id: number, frame: Frame): void => {
    frame_unschedule(frame)
    if (document.hidden) {
      const run = () => frame_run(id, performance.now())
      frame.wake = { by: 'worker', id: clock.timeout_set(run, hidden_frame_interval_ms) }
    } else {
      const handle = frame_request_real((time_ms) => frame_run(id, time_ms))
      frame.wake = { by: 'page', id: handle }
    }
  }

  window.requestAnimationFrame = (callback) => {
    assert(frames.size < hidden_frames_count_max, 'pending frames are bounded')
    id_last += 1
    const frame: Frame = { callback, wake: null }
    frames.set(id_last, frame)
    frame_schedule(id_last, frame)
    return id_last
  }

  window.cancelAnimationFrame = (id) => {
    const frame = frames.get(id)
    if (frame === undefined) return
    frames.delete(id)
    frame_unschedule(frame)
  }

  timers_install(clock)
  canvas_blobs_install()

  document.addEventListener('visibilitychange', () => {
    for (const [id, frame] of frames) frame_schedule(id, frame)
  })
}

type Timer = {
  readonly run: () => void

  readonly repeat_ms: number | null
  due_ms: number
  wake: Wake | null
}

function timers_install(clock: Clock): void {
  const timeout_set_real = window.setTimeout.bind(window)
  const timeout_clear_real = window.clearTimeout.bind(window)
  const interval_set_real = window.setInterval.bind(window)
  const interval_clear_real = window.clearInterval.bind(window)
  const timers = timers_start(clock, timeout_set_real, timeout_clear_real)

  const set = (repeats: boolean, handler: TimerHandler, wait?: number, args: unknown[] = []) => {
    if (typeof handler !== 'function') {
      return (repeats ? interval_set_real : timeout_set_real)(handler, wait, ...args)
    }

    return timers.set(repeats, () => handler(...args), Number(wait) > 0 ? Number(wait) : 0)
  }

  const clear = (id?: number): void => {
    if (typeof id === 'number' && timers.clear(id)) return

    timeout_clear_real(id)
    interval_clear_real(id)
  }

  const timeout_set = (handler: TimerHandler, wait?: number, ...args: unknown[]) =>
    set(false, handler, wait, args)
  const interval_set = (handler: TimerHandler, wait?: number, ...args: unknown[]) =>
    set(true, handler, wait, args)
  window.setTimeout = timeout_set as typeof window.setTimeout
  window.setInterval = interval_set as typeof window.setInterval
  window.clearTimeout = clear as typeof window.clearTimeout
  window.clearInterval = clear as typeof window.clearInterval
  document.addEventListener('visibilitychange', timers.moved)
}

function timers_start(
  clock: Clock,
  timeout_set_real: (run: () => void, wait_ms: number) => number,
  timeout_clear_real: (id: number) => void,
) {
  const timers = new Map<number, Timer>()
  let id_last = hidden_timeout_id_first

  const unschedule = (timer: Timer): void => {
    const { wake } = timer
    timer.wake = null
    if (wake?.by === 'page') timeout_clear_real(wake.id)
    if (wake?.by === 'worker') clock.timeout_clear(wake.id)
  }

  const schedule = (id: number, timer: Timer): void => {
    unschedule(timer)
    const wait_ms = Math.max(0, timer.due_ms - performance.now())
    const run = () => fire(id, timer)

    timer.wake = document.hidden
      ? { by: 'worker', id: clock.timeout_set(run, wait_ms) }
      : { by: 'page', id: timeout_set_real(run, wait_ms) }
  }

  const fire = (id: number, timer: Timer): void => {
    timer.wake = null

    if (timer.repeat_ms === null) {
      timers.delete(id)
    } else {
      timer.due_ms = performance.now() + timer.repeat_ms
      schedule(id, timer)
    }

    timer.run()
  }

  return {
    set: (repeats: boolean, run: () => void, wait_ms: number): number => {
      assert(timers.size < hidden_timeouts_count_max, 'waiting timers are bounded')
      assert(wait_ms >= 0, 'a wait is never negative')

      const repeat_ms = repeats ? Math.max(wait_ms, 4) : null
      const due_ms = performance.now() + wait_ms
      const timer: Timer = { run, repeat_ms, due_ms, wake: null }
      id_last += 1
      timers.set(id_last, timer)
      schedule(id_last, timer)
      return id_last
    },
    clear: (id: number): boolean => {
      const timer = timers.get(id)

      if (timer === undefined) return false

      timers.delete(id)
      unschedule(timer)
      return true
    },
    moved: (): void => {
      for (const [id, timer] of timers) schedule(id, timer)
    },
  }
}

function canvas_blobs_install(): void {
  const blob_real = HTMLCanvasElement.prototype.toBlob
  const worker = blob_worker_start(tlenv.isSafari)

  HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
    if (!document.hidden) {
      const real = () => blob_real.call(this, callback, type, quality)

      if (worker === null || !canvas_readable(this)) return real()

      worker.blob(this, type, quality).then((made) => (made ? callback(made) : real()), real)
      return
    }

    const url = this.toDataURL(type, quality)
    const [head, body] = url.split(',')
    const mime = /^data:([^;,]+);base64$/.exec(head ?? '')?.[1]
    const text = mime === undefined || body === undefined ? null : atob(body)
    const bytes = text && Uint8Array.from(text, (character) => character.charCodeAt(0))
    assert(bytes === null || bytes.length === text!.length, 'each character is one byte')

    queueMicrotask(() => callback(bytes ? new Blob([bytes], { type: mime }) : null))
  }
}

function canvas_readable(canvas: HTMLCanvasElement): boolean {
  const context = canvas.getContext('2d')

  if (context === null) return false

  try {
    context.getImageData(0, 0, 1, 1)
    return true
  } catch {
    return false
  }
}
