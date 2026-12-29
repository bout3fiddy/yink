// The page's side of a held list (formal/News.tla), on a clock the test holds: what it asks,
// when, and that nothing older than a change made here is ever shown.
import { expect, test } from 'bun:test'
import { news_encode, news_unchanged } from '../shared/news'
import { ListEdits } from './list_edits'
import { list_every_ms, list_poll, list_soon_ms, type ListRead } from './list_poll'

const version = (n: number) => n.toString(16).padStart(16, '0')
const list = (n: number) => news_encode(version(n), JSON.stringify({ n }))
const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve()
}

type Asked = { since: string | null; gone: AbortSignal; answer: (text: string | null) => void }

function page(versioned = true) {
  const asked: Asked[] = []
  const shown: number[] = []
  const failed: boolean[] = []
  const pauses: { ms: number; end: () => void }[] = []
  const clock = { now_ms: 0 }
  const sight = { hidden: false, back: () => {} }
  const edits = new ListEdits()
  const read: ListRead = (since, gone) =>
    new Promise((answer) => {
      asked.push({ since, gone, answer })
      gone.addEventListener('abort', () => answer(null))
    })
  const stop = list_poll(
    {
      read,
      parse: (text) => (JSON.parse(text) as { n?: number }).n ?? null,
      show: (n: number) => shown.push(n),
      edits,
      failed: (one) => failed.push(one),
    },
    {
      now_ms: () => clock.now_ms,
      hidden: () => sight.hidden,
      returns: (run) => {
        sight.back = run
        return () => (sight.back = () => {})
      },
      pause: (ms, ended) =>
        new Promise<void>((end) => {
          if (ended.aborted) return end()
          pauses.push({ ms, end })
          ended.addEventListener('abort', () => end())
        }),
    },
  )
  const answer = async (text: string | null) => {
    asked.at(-1)!.answer(text)
    await settle()
  }
  const next = async () => {
    const pause = pauses.at(-1)!
    clock.now_ms += pause.ms
    pause.end()
    await settle()
    return asked.at(-1)!
  }
  const told = (n: number) => (versioned ? list(n) : JSON.stringify({ n }))
  return { asked, shown, failed, pauses, clock, sight, edits, stop, answer, next, told }
}

test('a list shown is asked about by its version, and the next is shown as it comes', async () => {
  const { asked, shown, pauses, clock, answer, next, stop } = page()
  expect(asked.map((one) => one.since)).toEqual([null])
  await answer(list(1))
  expect(pauses.at(-1)!.ms).toBe(list_soon_ms)
  expect((await next()).since).toBe(version(1))

  // Held eight seconds with nothing new: asked again at once, as the wait was the computer's.
  clock.now_ms += 8000
  await answer(news_unchanged(version(1)))
  expect(pauses.at(-1)!.ms).toBe(list_soon_ms)
  expect((await next()).since).toBe(version(1))
  await answer(list(2))
  expect((await next()).since).toBe(version(2))
  expect(shown).toEqual([1, 2])
  stop()
})

// A computer from before versions answers at once, and so does one with no room to hold more:
// either is asked as often as it always was, never in a tight loop.
for (const kind of ['from before versions', 'with no room to wait'] as const) {
  test(`a computer ${kind} is asked every few seconds`, async () => {
    const { shown, pauses, answer, next, told, stop } = page(kind !== 'from before versions')
    await answer(told(1))
    const { since } = await next()
    expect(since).toBe(kind === 'from before versions' ? null : version(1))
    await answer(since === null ? told(1) : news_unchanged(since))
    expect(pauses.at(-1)!.ms).toBe(list_every_ms)
    await next()
    await answer(told(1))
    expect(pauses.at(-1)!.ms).toBe(list_every_ms)
    expect(shown).toEqual([1])
    stop()
  })
}

test('no answer, or one that cannot be read, keeps the list and waits before asking', async () => {
  const { shown, failed, pauses, answer, next, stop } = page()
  await answer(list(1))
  await next()
  await answer(null)
  expect([failed.at(-1), pauses.at(-1)!.ms]).toEqual([true, list_every_ms])
  expect((await next()).since).toBe(version(1))
  await answer(news_encode(version(2), '{"other":1}'))
  expect([failed.at(-1), pauses.at(-1)!.ms]).toEqual([true, list_every_ms])
  expect((await next()).since).toBe(version(1))
  await answer(news_unchanged(version(1)))
  expect(failed.at(-1)).toBe(false)
  expect(shown).toEqual([1])
  stop()
})

test('a change made here ends the question before it, whose answer is never shown', async () => {
  const { asked, shown, edits, answer, next, stop } = page()
  await answer(list(1))
  const older = await next()
  edits.made()
  await settle()
  expect(older.gone.aborted).toBe(true)
  older.answer(list(1))
  await settle()
  // What is on screen came from here, not from the computer: the whole list is asked for.
  expect(asked.at(-1)!.since).toBeNull()
  expect(asked).toHaveLength(3)
  expect(shown).toEqual([1])
  await answer(list(2))
  expect(shown).toEqual([1, 2])
  stop()
})

// A move is on screen before the computer has it. Asked for then, the list would come back in
// its old order for a moment.
for (const how of ['kept', 'refused', 'lost'] as const) {
  test(`a move waits to be ${how} before the list is asked for again`, async () => {
    const { asked, pauses, edits, answer, next, stop } = page()
    await answer(list(1))
    await next()
    let end!: () => void
    const kept = new Promise<boolean>((resolve, reject) => {
      end = () => (how === 'lost' ? reject(Error('No answer.')) : resolve(how === 'kept'))
    })
    void edits.saving(kept)
    await settle()
    expect(asked).toHaveLength(2)
    expect(pauses.at(-1)!.ms).toBe(list_every_ms)
    await next()
    expect(asked).toHaveLength(2)
    end()
    await settle()
    expect(asked).toHaveLength(3)
    expect(asked.at(-1)!.since).toBeNull()
    expect(edits.settled).toBe(true)
    stop()
  })
}

test('two moves at once are both waited for', async () => {
  const { asked, edits, answer, stop } = page()
  await answer(list(1))
  const ends: (() => void)[] = []
  for (const _ of 'ab') void edits.saving(new Promise<void>((end) => ends.push(end)))
  ends[0]!()
  await settle()
  expect(asked).toHaveLength(1)
  ends[1]!()
  await settle()
  expect(asked).toHaveLength(2)
  stop()
})

test('a page out of sight asks nothing, and one back in sight asks at once', async () => {
  const { asked, sight, answer, next, stop } = page()
  await answer(list(1))
  sight.hidden = true
  await next()
  await next()
  expect(asked).toHaveLength(1)
  sight.hidden = false
  sight.back()
  await settle()
  expect(asked.at(-1)!.since).toBe(version(1))
  // A question held since before may have died with its connection.
  const held = asked.at(-1)!
  sight.back()
  await settle()
  expect(held.gone.aborted).toBe(true)
  expect(asked).toHaveLength(3)
  stop()
})

test('a page that leaves ends its question and asks no more', async () => {
  const { asked, shown, edits, sight, answer, next, stop } = page()
  await answer(list(1))
  const held = await next()
  stop()
  expect(held.gone.aborted).toBe(true)
  await answer(list(2))
  edits.made()
  sight.back()
  await settle()
  expect(asked).toHaveLength(2)
  expect(shown).toEqual([1])
})

test('a list refused as unpaired forgets every kept answer and ignores older reads', async () => {
  const { kept_write } = await import('./kept')
  const { list_read } = await import('./list_poll')
  const held = new Map<string, string>()
  const store = {
    get length() { return held.size },
    key: (i: number) => [...held.keys()][i] ?? null,
    getItem: (name: string) => held.get(name) ?? null,
    setItem: (name: string, value: string) => void held.set(name, value),
    removeItem: (name: string) => void held.delete(name),
  }
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const page = { reloads: 0 }
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: store, location: { reload: () => void page.reloads++ } },
  })
  try {
    held.set('draft', 'words')
    kept_write('sessions', 'secret')
    kept_write('latest', 'secret')
    kept_write('home', 'secret')
    let release!: (response: Response) => void
    const waiting = new Promise<Response>((resolve) => { release = resolve })
    const shown: string[] = []
    const kept: string[] = []
    const cleared: string[] = []
    const reads = [
      list_read('/api/sessions', async () => waiting),
      list_read('/api/latest', async () => Response.json({ code: 'unpaired' }, { status: 403 })),
    ]
    const stops = reads.map((read, i) => {
      const config = {
        read,
        parse: (text: string) => text,
        show: (text: string) => { shown.push(`${i}:${text}`) },
        keep: (text: string) => { kept.push(text) },
        refused: () => { cleared.push(String(i)) },
      }
      return list_poll(config, {
        now_ms: () => 0,
        hidden: () => false,
        returns: () => () => {},
        pause: (_ms, ended) => new Promise<void>((resolve) => {
          if (ended.aborted) return resolve()
          ended.addEventListener('abort', () => resolve(), { once: true })
        }),
      })
    })
    await settle()
    release(Response.json({ sessions: [] }))
    await settle()
    for (const stop of stops) stop()
    expect(cleared.sort()).toEqual(['0', '1'])
    expect(shown).toEqual([])
    expect(kept).toEqual([])
    expect([...held.keys()]).toEqual(['draft'])
    expect(page.reloads).toBe(1)
  } finally {
    if (prior) Object.defineProperty(globalThis, 'window', prior)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('a tab reloads for a refusal once and again only after a paired answer', async () => {
  const { kept_write } = await import('./kept')
  const { list_read } = await import('./list_poll')
  const store = () => {
    const held = new Map<string, string>()
    return {
      get length() { return held.size },
      key: (i: number) => [...held.keys()][i] ?? null,
      getItem: (name: string) => held.get(name) ?? null,
      setItem: (name: string, value: string) => void held.set(name, value),
      removeItem: (name: string) => void held.delete(name),
    }
  }
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const priorCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  const page = { reloads: 0 }
  const emptied: string[] = []
  let reloads_at_empty = -1
  const local = store()
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      delete: async (name: string) => {
        reloads_at_empty = page.reloads
        emptied.push(name)
        return true
      },
    },
  })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: local, sessionStorage: store(), setTimeout, clearTimeout,
      location: { reload: () => void page.reloads++ },
    },
  })
  const load = async (answer: () => Response) => {
    const read = list_read('/api/sessions', async () => answer())
    const stop = list_poll({ read, parse: (text: string) => text, show: () => {} }, {
      now_ms: () => 0, hidden: () => false, returns: () => () => {},
      pause: (_ms, ended) => new Promise<void>((resolve) => {
        if (ended.aborted) return resolve()
        ended.addEventListener('abort', () => resolve(), { once: true })
      }),
    })
    await settle()
    stop()
  }
  const refused = () => Response.json({ code: 'unpaired' }, { status: 403 })
  try {
    kept_write('sessions', 'old')
    await load(refused)
    expect(emptied.sort()).toEqual(['board-media-1', 'yink-app-1'])
    expect(reloads_at_empty).toBe(0)
    expect(page.reloads).toBe(1)
    expect(local.getItem('yink.kept.sessions')).toBeNull()
    await load(refused)
    expect(page.reloads).toBe(1)
    await load(() => new Response('{}'))
    await load(refused)
    expect(page.reloads).toBe(2)
  } finally {
    if (prior) Object.defineProperty(globalThis, 'window', prior)
    else Reflect.deleteProperty(globalThis, 'window')
    if (priorCaches) Object.defineProperty(globalThis, 'caches', priorCaches)
    else Reflect.deleteProperty(globalThis, 'caches')
  }
})
