import { assert } from '../shared/assert'

type Status = 'online' | 'offline' | 'error'

export type Watched = {
  readonly connectionStatus: Status
  onStatusChange(listener: (event: { status: Status }) => void): () => void
  onReceiveMessage(listener: () => void): () => void
  sendMessage(message: { type: 'ping' }): void
  restart(): void
}

export type After = (run: () => void, ms: number) => () => void

export const stuck_first_ms = 4_000
export const stuck_max_ms = 16_000

export const unanswered_first_ms = 8_000
export const unanswered_max_ms = 256_000

export const alive_ms = 3_000

const pings_unanswered_max = 2

const after_timeout: After = (run, ms) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

export function on_return(run: () => void): () => void {
  const seen = () => void (document.hidden || run())

  const shown = (event: PageTransitionEvent) => void (event.persisted && seen())
  document.addEventListener('visibilitychange', seen)
  window.addEventListener('pageshow', shown)
  window.addEventListener('online', seen)
  return () => {
    document.removeEventListener('visibilitychange', seen)
    window.removeEventListener('pageshow', shown)
    window.removeEventListener('online', seen)
  }
}

export function reconnect_watch(
  socket: Watched,
  visible: () => boolean = () => !document.hidden,
  after: After = after_timeout,
  returns: (run: () => void) => () => void = on_return,
): () => void {
  assert(typeof socket.restart === 'function', 'a watched connection can be made again')
  const watch = new Watch(socket, visible, after)
  const send = socket.sendMessage
  const restart = socket.restart
  const listen = socket.onReceiveMessage
  let unanswered = 0
  socket.onReceiveMessage = (listener) =>
    listen.call(socket, (...args: Parameters<typeof listener>) => {
      try {
        listener(...args)
      } catch (error) {
        if (socket.connectionStatus === 'online') socket.restart()
        throw error
      }
    })
  socket.sendMessage = ((message: { type?: unknown }) => {
    if (message.type === 'ping' && socket.connectionStatus === 'online') {
      if (unanswered >= pings_unanswered_max) {
        unanswered = 0
        restart.call(socket)
        return
      }
      unanswered++
    }
    send.call(socket, message as { type: 'ping' })
  }) as typeof socket.sendMessage
  socket.restart = () => {
    unanswered = 0
    restart.call(socket)
  }
  const ends = [
    socket.onStatusChange(({ status }) => {
      if (status !== 'online') unanswered = 0
      watch.changed(status)
    }),
    socket.onReceiveMessage(() => {
      unanswered = 0
      watch.heard()
    }),
    returns(() => watch.returned()),
    () => {
      socket.sendMessage = send
      socket.restart = restart
      socket.onReceiveMessage = listen
      watch.disarm()
    },
  ]
  return () => ends.forEach((end) => end())
}

class Watch {
  private wait_ms = stuck_first_ms
  private answer_ms = unanswered_first_ms

  private phase: 'offline' | 'awaiting' | 'checking' | 'answered' | 'probing' | 'refused'

  private call_off: (() => void) | null = null

  constructor(
    private readonly socket: Watched,
    private readonly visible: () => boolean,
    private readonly after: After,
  ) {
    const status = socket.connectionStatus
    this.phase = status === 'online' ? 'answered' : status === 'error' ? 'refused' : 'offline'
    if (this.phase === 'offline') this.arm(this.stuck, this.wait_ms)
  }

  changed(status: Status): void {
    if (status === 'offline') {
      if (this.phase !== 'offline') this.arm(this.stuck, this.wait_ms)

      this.phase = 'offline'
      return
    }

    this.wait_ms = stuck_first_ms
    this.phase = status === 'online' ? 'awaiting' : 'refused'
    this.disarm()

    if (status === 'online') this.arm(this.unanswered, this.answer_ms)
  }

  heard(): void {
    if (this.socket.connectionStatus !== 'online') return

    this.phase = 'answered'
    this.answer_ms = unanswered_first_ms
    this.disarm()
  }

  returned(): void {
    const status = this.socket.connectionStatus
    this.wait_ms = stuck_first_ms
    this.answer_ms = unanswered_first_ms

    if (status === 'offline') return this.arm(this.stuck, this.wait_ms)

    if (status !== 'online') return

    if (this.phase === 'awaiting') {
      this.phase = 'checking'
      return this.arm(this.unanswered, alive_ms)
    }
    if (this.phase === 'probing' || this.phase === 'checking') return
    this.phase = 'probing'

    this.arm(this.silent, alive_ms)
    this.socket.sendMessage({ type: 'ping' })
  }

  disarm(): void {
    this.call_off?.()
    this.call_off = null
  }

  private arm(run: () => void, ms: number): void {
    assert(ms > 0, 'a wait takes time')
    this.disarm()
    this.call_off = this.after(() => {
      this.call_off = null
      run()
    }, ms)
  }

  private readonly stuck = (): void => {
    const { wait_ms } = this
    assert(wait_ms >= stuck_first_ms && wait_ms <= stuck_max_ms, 'the wait is bounded')

    if (this.socket.connectionStatus !== 'offline') return

    if (this.visible()) {
      this.socket.restart()
      this.wait_ms = Math.min(stuck_max_ms, wait_ms * 2)
    }

    this.arm(this.stuck, this.wait_ms)
  }

  private readonly unanswered = (): void => {
    const { answer_ms } = this
    assert(answer_ms >= unanswered_first_ms && answer_ms <= unanswered_max_ms, 'a bounded wait')

    if (this.socket.connectionStatus !== 'online') return
    if (this.phase !== 'awaiting' && this.phase !== 'checking') return

    if (!this.visible()) {
      this.phase = 'awaiting'
      return this.arm(this.unanswered, answer_ms)
    }

    this.answer_ms = Math.min(unanswered_max_ms, answer_ms * 2)
    this.socket.restart()
  }

  private readonly silent = (): void => {
    if (this.socket.connectionStatus === 'online') this.socket.restart()
  }
}
