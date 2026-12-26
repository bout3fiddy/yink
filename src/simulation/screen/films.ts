// A film in a page: brought by the browser's own network, never by the way the page has made to its
// computer, and played by the clock. It has no pictures to show, only their size and its length.
// The classes are shared by all windows, so this is done once.

import { film_read, type Film } from '../pen/files'
import type { DomModule } from './dom'
import type { Page } from './page'

type Any = any
type Playing = {
  src: string
  film: Film | null
  wrong: { code: number; message: string } | null
  at_s: number
  // When it went on from `at_s`, while it plays.
  since_ms: number | null
  ended: boolean
  // Its last word of how far it is, so that one that was stopped says nothing more.
  turn: number
  waits: ((ok: boolean) => void)[]
  frames: Map<number, (now: number, info: { mediaTime: number }) => void>
}
const tell_ms = 250
const empty = (src: string): Playing => ({
  src, film: null, wrong: null, at_s: 0, since_ms: null, ended: false, turn: 0, waits: [],
  frames: new Map(),
})
const all = new WeakMap<object, Playing>()

const page_of = (element: Any): Page | null => element.ownerDocument?.defaultView?.__page ?? null
const now_ms = (element: Any) => page_of(element)?.world.clock.elapsed_ms() ?? 0
function of(element: Any): Playing {
  const known = all.get(element) ?? empty('')
  all.set(element, known)
  return known
}

function at_s(element: Any): number {
  const { at_s: from, since_ms, film } = of(element)
  if (since_ms === null) return from
  return Math.min(film?.seconds ?? 0, from + (now_ms(element) - since_ms) / 1000)
}

function tell(element: Any, ...names: string[]): void {
  const page = page_of(element)
  if (page === null) return
  page.enter(() => {
    for (const name of names) element.dispatchEvent(new page.window.Event(name))
  })
}

// From the beginning, as when it gets another address or is told to load again.
function load(element: Any): void {
  const page = page_of(element)
  const src = element.getAttribute('src') ?? ''
  for (const wait of of(element).waits) wait(false)
  const playing = empty(src)
  all.set(element, playing)
  if (page === null || src === '') return
  void page.film_bytes(src).then((bytes) => {
    if (all.get(element) !== playing || page.program.gone) return
    playing.film = bytes === null ? null : film_read(bytes)
    if (playing.film === null) {
      playing.wrong = { code: 4, message: 'The operation is not supported.' }
      for (const wait of playing.waits.splice(0)) wait(false)
      return tell(element, 'error')
    }
    playing.at_s = Math.min(playing.film.seconds, Number(/#t=([\d.]+)/.exec(src)?.[1] ?? 0))
    tell(element, 'durationchange', 'loadedmetadata', 'loadeddata', 'canplay', 'canplaythrough')
    if (element.autoplay) void play(element)
    for (const wait of playing.waits.splice(0)) wait(true)
  })
}

// Goes on until its end, and says every quarter of a second how far it is.
function go_on(element: Any, turn: number): void {
  const page = page_of(element)
  const playing = of(element)
  if (page === null || playing.since_ms === null || playing.turn !== turn) return
  const left_ms = ((playing.film?.seconds ?? 0) - at_s(element)) * 1000
  page.beside(() => {
    if (playing.turn !== turn || playing.since_ms === null || all.get(element) !== playing) return
    const mediaTime = at_s(element)
    const frames = [...playing.frames.values()]
    playing.frames.clear()
    for (const run of frames) run(now_ms(element), { mediaTime })
    element.dispatchEvent(new page.window.Event('timeupdate'))
    if (left_ms > tell_ms) return go_on(element, turn)
    Object.assign(playing, { at_s: playing.film!.seconds, since_ms: null, ended: true })
    element.dispatchEvent(new page.window.Event('pause'))
    element.dispatchEvent(new page.window.Event('ended'))
  }, Math.max(1, Math.min(tell_ms, left_ms)))
}

const refused = (name: string, words: string) => new DOMException(words, name)

async function play(element: Any): Promise<void> {
  const page = page_of(element)
  const playing = of(element)
  if (page === null || playing.since_ms !== null) return
  // With sound, only once somebody pressed something there.
  if (!page.touched && !element.muted && !element.hasAttribute('muted')) {
    throw refused('NotAllowedError', 'The request is not allowed by the user agent.')
  }
  if (playing.film === null && playing.wrong === null && playing.src !== '') {
    await new Promise<boolean>((done) => void playing.waits.push(done))
  }
  if (all.get(element) !== playing || playing.film === null) {
    throw refused('NotSupportedError', 'The operation is not supported.')
  }
  if (playing.ended) playing.at_s = 0
  playing.ended = false
  playing.since_ms = now_ms(element)
  tell(element, 'play', 'playing')
  go_on(element, ++playing.turn)
}

function pause(element: Any): void {
  const playing = of(element)
  if (playing.since_ms === null) return
  playing.at_s = at_s(element)
  playing.since_ms = null
  playing.turn += 1
  tell(element, 'timeupdate', 'pause')
}

function seek(element: Any, to_s: number): void {
  const playing = of(element)
  if (playing.film === null || !Number.isFinite(to_s)) return
  playing.at_s = Math.max(0, Math.min(playing.film.seconds, to_s))
  if (playing.since_ms !== null) playing.since_ms = now_ms(element)
  playing.ended = false
  tell(element, 'seeking', 'timeupdate', 'seeked')
}

export function films_fill_in(dom: DomModule): void {
  const { prototype } = (dom as Any).HTMLMediaElement
  const { setAttribute, removeAttribute } = prototype
  const own: Record<string, [get: (element: Any) => unknown, set?: (one: Any, to: Any) => void]> = {
    src: [(one) => one.getAttribute('src') ?? '', (one, to) => one.setAttribute('src', to)],
    currentSrc: [(one) => of(one).src],
    readyState: [(one) => of(one).film === null ? 0 : 4],
    networkState: [(one) => of(one).wrong !== null ? 3 : of(one).src === '' ? 0 : 1],
    error: [(one) => of(one).wrong],
    duration: [(one) => of(one).film?.seconds ?? Number.NaN],
    currentTime: [at_s, seek],
    paused: [(one) => of(one).since_ms === null],
    ended: [(one) => of(one).ended],
    videoWidth: [(one) => of(one).film?.width ?? 0],
    videoHeight: [(one) => of(one).film?.height ?? 0],
  }
  for (const [name, [get, set]] of Object.entries(own)) {
    Object.defineProperty(prototype, name, {
      get(this: Any) { return get(this) },
      set(this: Any, to: unknown) { set?.(this, to) },
      configurable: true,
    })
  }
  Object.assign(prototype, {
    setAttribute(this: Any, name: string, value: unknown) {
      setAttribute.call(this, name, value)
      if (name === 'src') load(this)
    },
    removeAttribute(this: Any, name: string) {
      removeAttribute.call(this, name)
    },
    load(this: Any) { load(this) },
    play(this: Any) { return play(this) },
    pause(this: Any) { pause(this) },
    requestVideoFrameCallback(this: Any, run: (now: number, info: any) => void) {
      const { frames } = of(this)
      const id = Math.max(0, ...frames.keys()) + 1
      frames.set(id, run)
      return id
    },
    cancelVideoFrameCallback(this: Any, id: number) { of(this).frames.delete(id) },
  })
}
