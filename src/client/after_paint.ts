import { time_real, type Time } from '../shared/time'

// Runs `run` after the canvas has painted, then between tasks, and returns how to call it off.
// iPad Safari has no idle callback.
export function after_paint(run: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const frame = requestAnimationFrame(() => {
    timer = setTimeout(run, 0)
  })
  return () => {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
  }
}

// A preview must keep moving in a hidden window. A tab can lose visibility
// after requesting a frame, so even a visible page needs a second way to yield.
// Camera and input work that requires a real paint still uses after_paint.
const paint_wait_ms_max = 250

export function preview_turn(
  run: () => void,
  paint = after_paint,
  time: Time = time_real,
  hidden = globalThis.document?.hidden,
): () => void {
  let active = true
  let stop_frame = () => {}
  const timer = time.timeout_set(finish, hidden ? 0 : paint_wait_ms_max)
  if (!hidden) stop_frame = paint(finish)
  return cancel

  function cancel() {
    if (!active) return
    active = false
    time.timeout_clear(timer)
    stop_frame()
  }

  function finish() {
    if (!active) return
    cancel()
    run()
  }
}

type Tasks = {
  postTask(task: () => void, options: { priority: 'background' }): Promise<void>
}

// Cold bounds and the SDK's SVG style reads can take hundreds of turns. Nested
// timers add a delay to every slice. Post at the lowest priority where available
// so input can run first, then continue as soon as the browser is free.
export function background_turn(): Promise<void> {
  const { scheduler } = globalThis as { scheduler?: Tasks }
  if (scheduler?.postTask) return scheduler.postTask(() => {}, { priority: 'background' })
  return new Promise<void>((done) => setTimeout(done, 0))
}
