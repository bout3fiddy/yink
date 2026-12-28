// Find a GIF: a sheet from the foot of the chat with a field and what Giphy has for its words,
// moving, two across. A press on one puts it in the message, and the sheet goes. The computer
// asks Giphy, with the person's own key; the first time, the sheet asks for that key instead.
// Only the newest words are ever answered, and nothing is asked once the sheet is put away
// (formal/Gifs.tla).

import { useEffect, useMemo, useRef, useState } from 'react'
import { assert } from '../shared/assert'
import { gif_bytes_max } from '../shared/gif'
import { gif_id_pattern, gif_query_chars_max, gifs_found_max, gifs_path } from '../shared/gifs'
import type { GifFound } from '../shared/gifs'
import { BottomSheet } from './bottom_sheet'
import { Button, ButtonLink } from './button'
import { giphy_mark } from './giphy_mark'
import { GifMoving } from './motion'
import { icon_search } from './icons'
import { reply_unused } from './page_generation'
import { write } from './settings_data'
import { signal_within } from './signal_within'
import { Spinner } from './spinner'
import './gif_search.css'

const key_page = 'https://developers.giphy.com/dashboard/'

// Words still being typed are not asked for: the free key has a hundred searches an hour.
const typed_ms = 450
const ask_ms = 15_000
const failed = 'Giphy did not answer. Try again.'

const file_path = (id: string, look: 'tile' | 'still' | 'whole') =>
  `${gifs_path}/file?${new URLSearchParams({ id, look })}`

type Found =
  | { state: 'key' }
  | { state: 'found'; gifs: readonly GifFound[] }
  | { state: 'refused'; why: string }

const size = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0

// What the computer found, checked: anything else reads as no answer.
export function gifs_read(value: unknown): GifFound[] | null {
  const found = (value as { found?: unknown } | null)?.found

  if (!Array.isArray(found) || found.length > gifs_found_max) return null

  const valid = found.every(
    (one: Partial<GifFound> | null) =>
      typeof one?.id === 'string' &&
      gif_id_pattern.test(one.id) &&
      typeof one.title === 'string' &&
      size(one.width) &&
      size(one.height),
  )
  return valid ? (found as GifFound[]) : null
}

async function search(words: string, gone: AbortSignal): Promise<Found> {
  try {
    const signal = signal_within(ask_ms, gone)
    const path = `${gifs_path}?${new URLSearchParams({ q: words })}`
    const response = await fetch(path, { cache: 'no-store', signal })
    const value = (await response.json()) as { code?: unknown; message?: unknown } | null

    if (response.ok) {
      const gifs = gifs_read(value)
      return gifs === null ? { state: 'refused', why: failed } : { state: 'found', gifs }
    }

    if (value?.code === 'no_key') return { state: 'key' }

    return { state: 'refused', why: typeof value?.message === 'string' ? value.message : failed }
  } catch {
    return { state: 'refused', why: failed }
  }
}

async function whole(id: string, gone: AbortSignal): Promise<File | null> {
  try {
    const response = await fetch(file_path(id, 'whole'), { signal: signal_within(ask_ms, gone) })

    if (!response.ok) {
      reply_unused(response)
      return null
    }

    const blob = await response.blob()
    return blob.size > 0 && blob.size <= gif_bytes_max
      ? new File([blob], 'giphy.gif', { type: 'image/gif' })
      : null
  } catch {
    return null
  }
}

// Two columns, each GIF under the shorter one so far, in the order found.
export function gif_columns(gifs: readonly GifFound[]): [GifFound[], GifFound[]] {
  const columns: [GifFound[], GifFound[]] = [[], []]
  const tall = [0, 0]

  for (const gif of gifs) {
    assert(gif.width > 0 && gif.height > 0, 'a GIF has a shape')
    const to = tall[0]! <= tall[1]! ? 0 : 1
    columns[to].push(gif)
    tall[to]! += gif.height / gif.width
  }

  return columns
}

type Props = {
  open: boolean
  close: () => void

  // Puts the GIF in the message, and the sheet away.
  take: (gif: File) => void
}

export function GifSearch({ open, close, take }: Props) {
  return (
    <BottomSheet
      name="gif-search"
      open={open}
      title="Find a GIF"
      line={null}
      close={close}
      foot={<img className="gifs__giphy" src={giphy_mark} alt="Powered by GIPHY" />}
    >
      <Search take={take} />
    </BottomSheet>
  )
}

function Search({ take }: Pick<Props, 'take'>) {
  const [words, words_set] = useState('')
  const [found, found_set] = useState<Found | null>(null)
  const [asking, asking_set] = useState(true)
  const [keyed, keyed_set] = useState(0)
  const asked = words.trim()
  useEffect(() => {
    // Words typed since, or the sheet put away, end this question: its answer is never shown.
    const gone = new AbortController()
    const ask = async () => {
      asking_set(true)
      const answer = await search(asked, gone.signal)

      if (gone.signal.aborted) return

      asking_set(false)
      found_set(answer)
    }
    const waiting = setTimeout(() => void ask(), asked === '' ? 0 : typed_ms)
    return () => {
      clearTimeout(waiting)
      gone.abort()
    }
  }, [asked, keyed])

  if (found?.state === 'key') return <KeyAsked kept={() => keyed_set((count) => count + 1)} />

  return (
    <div className="gifs">
      <label className="gifs__field">
        {icon_search}
        <input
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          aria-label="Search GIFs"
          placeholder="Search"
          maxLength={gif_query_chars_max}
          value={words}
          onChange={(event) => words_set(event.target.value)}
        />
        {asking && found !== null && <Spinner />}
      </label>
      {found === null && (
        <div className="gifs__none" role="status" aria-label="Loading">
          <Spinner />
        </div>
      )}
      {found?.state === 'refused' && (
        <p className="gifs__none" role="alert">
          {found.why}
        </p>
      )}
      {found?.state === 'found' && found.gifs.length === 0 && (
        <p className="gifs__none" role="status">
          Nothing found
        </p>
      )}
      {found?.state === 'found' && <Tiles gifs={found.gifs} take={take} />}
    </div>
  )
}

function Tiles({ gifs, take }: Pick<Props, 'take'> & { gifs: readonly GifFound[] }) {
  const [taking, taking_set] = useState<string | null>(null)
  const [missed, missed_set] = useState<string | null>(null)
  const gone = useRef<AbortController | null>(null)
  const columns = useMemo(() => gif_columns(gifs), [gifs])
  useEffect(() => () => gone.current?.abort(), [])
  const press = async (id: string) => {
    // One press takes one GIF: a second waits for nothing, as the sheet is on its way out.
    if (gone.current !== null) return

    const own = new AbortController()
    gone.current = own
    taking_set(id)
    missed_set(null)
    const gif = await whole(id, own.signal)

    if (own.signal.aborted) return
    if (gif !== null) return take(gif)

    gone.current = null
    taking_set(null)
    missed_set(id)
  }
  return (
    <div className="gifs__columns" data-taking={taking !== null || undefined}>
      {missed !== null && (
        <p className="gifs__missed" role="alert">
          {failed}
        </p>
      )}
      {columns.map((column, index) => (
        <div key={index} className="gifs__column">
          {column.map(({ id, width, height, title }) => (
            <button
              key={id}
              type="button"
              className="gifs__tile"
              aria-label={title}
              aria-busy={taking === id}
              style={{ aspectRatio: `${width} / ${height}` }}
              onClick={() => void press(id)}
            >
              <GifMoving url={file_path(id, 'tile')} still={file_path(id, 'still')} />
              {taking === id && <Spinner />}
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}

function KeyAsked({ kept }: { kept: () => void }) {
  const [key, key_set] = useState('')
  const [refusal, refusal_set] = useState<string | null>(null)
  const [saving, saving_set] = useState(false)
  const save = async () => {
    saving_set(true)
    const said = await write(`${gifs_path}/key`, { key: key.trim() })
    saving_set(false)
    refusal_set(said)

    if (said === null) kept()
  }
  return (
    <form
      className="gifs gifs--key"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <label className="gifs__field">
        <input
          type="password"
          autoComplete="off"
          aria-label="Giphy key"
          placeholder="Giphy key"
          value={key}
          onChange={(event) => {
            key_set(event.target.value)
            refusal_set(null)
          }}
        />
      </label>
      {refusal !== null && (
        <p className="gifs__refusal" role="alert">
          {refusal}
        </p>
      )}
      <div className="sheet-foot">
        <ButtonLink kind="quiet" href={key_page} target="_blank" rel="noreferrer">
          Get a free key
        </ButtonLink>
        <Button kind="main" type="submit" disabled={key.trim() === '' || saving}>
          Save
        </Button>
      </div>
    </form>
  )
}
