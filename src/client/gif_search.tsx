// Find a GIF: a button in the message box and a small panel over it, with a field and what Giphy
// has for its words, moving, two across. A press on one puts it in the message, and the panel
// goes. The computer asks Giphy, with the person's own key; the first time, the panel asks for
// that key instead. Only the newest words are ever answered, and nothing once it is put away
// (formal/Gifs.tla).

import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { Gif } from '@phosphor-icons/react/dist/csr/Gif'
import { assert } from '../shared/assert'
import { gif_bytes_max } from '../shared/gif'
import { gif_id_pattern, gif_query_chars_max, gifs_found_max, gifs_path } from '../shared/gifs'
import type { GifFound, GifFrom } from '../shared/gifs'
import { Button, ButtonLink } from './button'
import { giphy_mark } from './giphy_mark'
import { GifMoving, Presence } from './motion'
import { use_popover } from './popover'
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
const missing = 'That one did not come. Try another.'

// A tall GIF shows its middle in the panel, no taller than this for its width.
const tall_max = 1.25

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
      (one.alt === undefined || typeof one.alt === 'string') &&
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
    tall[to]! += Math.min(gif.height / gif.width, tall_max)
  }

  return columns
}

type PickerProps = {
  disabled: boolean

  // Puts the GIF in the message.
  take: (gif: File, from: GifFrom) => void

  // Whether words were being written as the panel opened, and how the keyboard goes back there.
  editing: MutableRefObject<boolean>
  focus_return: (root: HTMLElement | null, editing: boolean) => void
}

// The button in the message box, and the panel it opens over it. The same button shuts it.
export function GifPicker({ disabled, take, editing, focus_return }: PickerProps) {
  const [open, open_set] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const close = () => open_set(false)
  const finish = () => {
    close()
    requestAnimationFrame(() => focus_return(root.current, editing.current))
  }
  use_popover(open, root, { close, finish })
  const toggle = () => {
    if (open) return finish()

    editing.current = document.activeElement?.id === 'chat-field'
    open_set(true)
  }
  const took = (gif: File, from: GifFrom) => {
    close()
    take(gif, from)
  }
  return (
    <div ref={root} className="gif-picker">
      <Button
        kind="icon"
        className="chat__gif"
        aria-label="GIF"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled && !open}
        onMouseDown={(event) => event.preventDefault()}
        onClick={toggle}
      >
        <Gif weight="regular" />
      </Button>
      <Presence show={open}>
        <div className="gifs" role="dialog" aria-label="Find a GIF">
          <Search take={took} close={finish} />
        </div>
      </Presence>
    </div>
  )
}

type SearchProps = { take: PickerProps['take']; close: () => void }

function Search({ take, close }: SearchProps) {
  const [words, words_set] = useState('')
  const [found, found_set] = useState<Found | null>(null)
  const [asking, asking_set] = useState(true)
  const [keyed, keyed_set] = useState(0)
  const asked = words.trim()
  useEffect(() => {
    // Words typed since, or the panel put away, end this question: its answer is never shown.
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

  if (found?.state === 'key') {
    return <KeyAsked kept={() => keyed_set((count) => count + 1)} close={close} />
  }

  return (
    <>
      <div className="gifs__head">
        <label className="gifs__field">
          {asking && found !== null ? <Spinner /> : icon_search}
          <input
            type="search"
            // With a mouse there are keys to type with; a finger would only raise the keyboard
            // over what is liked now.
            autoFocus={matchMedia('(pointer: fine)').matches}
            enterKeyHint="search"
            autoComplete="off"
            aria-label="Search GIFs"
            placeholder="Search"
            maxLength={gif_query_chars_max}
            value={words}
            onChange={(event) => words_set(event.target.value)}
          />
        </label>
        <Button kind="close" aria-label="Close" onClick={close} />
      </div>
      <Nothing found={found} />
      {found?.state === 'found' && found.gifs.length > 0 && (
        <Tiles key={asked} searched={asked} gifs={found.gifs} take={take} />
      )}
      <img className="gifs__giphy" src={giphy_mark} alt="Powered by GIPHY" />
    </>
  )
}

// What stands where the GIFs will be: that they are on their way, that there are none, or why.
function Nothing({ found }: { found: Found | null }) {
  if (found === null) {
    return (
      <div className="gifs__none" role="status" aria-label="Loading">
        <Spinner />
      </div>
    )
  }

  if (found.state === 'refused') {
    return (
      <p className="gifs__none" role="alert">
        {found.why}
      </p>
    )
  }

  if (found.state !== 'found' || found.gifs.length > 0) return null

  return (
    <p className="gifs__none" role="status">
      Nothing found
    </p>
  )
}

type TilesProps = Pick<SearchProps, 'take'> & { searched: string; gifs: readonly GifFound[] }

function Tiles({ searched, gifs, take }: TilesProps) {
  const [taking, taking_set] = useState<string | null>(null)
  const [missed, missed_set] = useState<string | null>(null)
  const gone = useRef<AbortController | null>(null)
  const columns = useMemo(() => gif_columns(gifs), [gifs])
  useEffect(() => () => gone.current?.abort(), [])
  const press = async ({ id, title, alt = '' }: GifFound) => {
    // One press takes one GIF: a second waits for nothing, as the panel is on its way out.
    if (gone.current !== null) return

    const own = new AbortController()
    gone.current = own
    taking_set(id)
    missed_set(null)
    const gif = await whole(id, own.signal)

    if (own.signal.aborted) return
    if (gif !== null) return take(gif, { searched, title, alt })

    gone.current = null
    taking_set(null)
    missed_set(id)
  }
  return (
    <>
      {missed !== null && (
        <p className="gifs__missed" role="alert">
          {missing}
        </p>
      )}
      <div className="gifs__columns" data-taking={taking !== null || undefined}>
      {columns.map((column, index) => (
        <div key={index} className="gifs__column">
          {column.map((gif) => (
            <button
              key={gif.id}
              type="button"
              className="gifs__tile"
              aria-label={gif.title}
              aria-busy={taking === gif.id}
              style={{
                aspectRatio: `${gif.width} / ${Math.min(gif.height, gif.width * tall_max)}`,
              }}
              onClick={() => void press(gif)}
            >
              <GifMoving url={file_path(gif.id, 'tile')} still={file_path(gif.id, 'still')} />
              {taking === gif.id && <Spinner />}
            </button>
          ))}
        </div>
      ))}
      </div>
    </>
  )
}

function KeyAsked({ kept, close }: { kept: () => void; close: () => void }) {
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
      className="gifs__key"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <div className="gifs__head">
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
        <Button kind="close" aria-label="Close" onClick={close} />
      </div>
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
