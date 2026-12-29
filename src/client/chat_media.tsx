import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DOMAttributes, MouseEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { assert } from '../shared/assert'
import { png_header } from '../shared/chat_crop'
import { film_length } from './chat_film'
import type { Mine } from './chat_thread'
import { use_dialog } from './confirm_delete'
import { gif_length } from '../shared/gif_sheet'
import { gif_file } from '../shared/gifs'
import { GifMoving } from './motion'
import { icon_film } from './icons'
import { use_media, type Shown, type ShownGif } from './media_kept'
import { film_key, type Thumbs } from './picture_thumbs'
import './chat_media.css'
import { Button } from './button'

const tile_width_px = 264
const tile_height_px = 300
const small_width_px = 120
const tile_edge_min_px = 96

const tiles_shown_max = 4

type Seen = { url: string; width: number; height: number; gif?: ShownGif }

export function MediaSent({ mine, thumbs, session }: MediaProps) {
  assert(mine.cropped === true || mine.filmed === true, 'a message took pictures or a video')
  const kept = use_media(session, mine.request_id)

  if (mine.filmed) return <FilmSent mine={mine} thumbs={thumbs} kept={kept} />

  return <PicturesSent mine={mine} thumbs={thumbs} kept={kept} />
}

type MediaProps = { mine: Mine; thumbs: Thumbs; session: string }
type SentProps = { mine: Mine; thumbs: Thumbs; kept: Shown | 'gone' | null }

function small_seen(url: string | undefined): Seen | null {
  const prefix = 'data:image/png;base64,'

  if (url === undefined || !url.startsWith(prefix)) return null

  const size = png_header(url.slice(prefix.length, prefix.length + 32))
  return size && { url, width: size.width_px, height: size.height_px }
}

function fitted(seen: Pick<Seen, 'width' | 'height'> | null, width_max: number) {
  const { width, height } = seen ?? { width: 16, height: 9 }
  const scale = Math.min(width_max / width, tile_height_px / height)
  const edge_min = Math.min(tile_edge_min_px, width_max)
  return {
    width: Math.round(Math.max(edge_min, Math.min(width_max, width * scale))),
    height: Math.round(Math.max(edge_min, Math.min(tile_height_px, height * scale))),
  }
}

function PicturesSent({ mine, thumbs, kept }: SentProps) {
  const count = mine.pictures_count ?? 1
  const [open, open_set] = useState<number | null>(null)
  const small = mine.request_id === null ? undefined : thumbs[mine.request_id]
  const whole = kept !== null && kept !== 'gone' && kept.pictures.length === count
  const moving = whole && count === 1 && kept.pictures[0]!.gif !== undefined
  const words = count > 1 ? `${count} pictures` : moving ? 'GIF' : 'Picture'
  const seen: (Seen | null)[] = Array.from({ length: count }, (_, index) =>
    whole ? kept.pictures[index]! : small?.length === count ? small_seen(small[index]) : null,
  )

  if (seen.some((one) => one === null)) return kept === null ? null : <MediaWord words={words} />

  const width_max = whole || kept === null ? tile_width_px : small_width_px
  const box = count === 1 ? fitted(seen[0]!, width_max) : { width: width_max, height: undefined }
  const shown = seen.slice(0, tiles_shown_max) as Seen[]
  const more = count - shown.length
  const name = (index: number) =>
    count > 1 ? `picture ${index + 1} of ${count}` : moving ? 'GIF' : 'picture'
  return (
    <div className="media" role="group" aria-label={words} data-count={Math.min(count, 4)}>
      <div className="media__tiles" style={{ width: box.width, height: box.height }}>
        {shown.map((one, index) => (
          <Tile
            key={index}
            seen={one}
            name={name(index)}
            open={whole ? () => open_set(index) : null}
            more={index === shown.length - 1 && more > 0 ? more : 0}
          />
        ))}
      </div>
      {whole && open !== null && (
        <Viewer label="Pictures" close={() => open_set(null)}>
          {() => <Strip pictures={kept.pictures} start={open} />}
        </Viewer>
      )}
    </div>
  )
}

function GifSeen({ gif, still }: { gif: ShownGif; still: string }) {
  const giphy = 'giphy' in gif ? gif.giphy : null
  const [sharp, sharp_set] = useState(false)
  useEffect(() => {
    if (giphy === null) return

    let here = true
    const image = new Image()
    image.src = gif_file(giphy, 'whole')
    image.decode().then(() => here && sharp_set(true), () => {})
    return () => { here = false }
  }, [giphy])
  const url = 'giphy' in gif ? gif_file(gif.giphy, sharp ? 'whole' : 'tile') : gif.url
  return <GifMoving url={url} still={still} />
}

type TileProps = {
  seen: Seen
  name: string
  open: (() => void) | null
  more: number
}

function Tile({ seen, name, open, more }: TileProps) {
  const inner = (
    <>
      {seen.gif ? (
        <GifSeen gif={seen.gif} still={seen.url} />
      ) : (
        <img src={seen.url} alt="" draggable={false} />
      )}
      {seen.gif && more === 0 && <span className="media__length">GIF</span>}
      {more > 0 && <span className="media__more">+{more}</span>}
    </>
  )

  if (open === null) {
    const label = name[0]!.toUpperCase() + name.slice(1)
    return (
      <span className="media__tile" role="img" aria-label={label}>
        {inner}
      </span>
    )
  }

  return (
    <button type="button" className="media__tile" aria-label={`Open ${name}`} onClick={open}>
      {inner}
    </button>
  )
}

function FilmSent({ mine, thumbs, kept }: SentProps) {
  const [open, open_set] = useState(false)
  const film = kept !== null && kept !== 'gone' ? kept.film : null
  const small = mine.request_id === null ? undefined : thumbs[film_key(mine.request_id)]?.[0]
  const frame: Seen | null = film?.poster ?? small_seen(small)
  const length = mine.filmed_seconds === undefined ? null : film_length(mine.filmed_seconds)
  const words = length === null ? 'Video' : `Video, ${length}`

  if (film === null && frame === null) return kept === null ? null : <MediaWord words={words} />

  const box = fitted(frame, film !== null || kept === null ? tile_width_px : small_width_px)
  const inner = (
    <>
      {frame && <img src={frame.url} alt="" draggable={false} />}
      <span className="media__play" aria-hidden="true">
        {icon_film}
      </span>
      {length !== null && <span className="media__length">{length}</span>}
    </>
  )
  return (
    <div className="media" data-count="1">
      <div className="media__tiles" style={box}>
        {film === null ? (
          <span className="media__tile media__film" role="img" aria-label={words}>
            {inner}
          </span>
        ) : (
          <button
            type="button"
            className="media__tile media__film"
            aria-label={`Play ${words.toLowerCase()}`}
            onClick={() => open_set(true)}
          >
            {inner}
          </button>
        )}
      </div>
      {film !== null && open && (
        <Viewer label="Video" close={() => open_set(false)}>
          {() => <FilmPlayed video={film.url} poster={film.poster?.url ?? null} />}
        </Viewer>
      )}
    </div>
  )
}

function MediaWord({ words }: { words: string }) {
  return (
    <div className="media media--word">
      <span className="media__word">
        {words.startsWith('Video') && icon_film}
        {words}
      </span>
    </div>
  )
}

type ViewerProps = {
  label: string
  close: () => void

  events?: DOMAttributes<HTMLDialogElement>

  children: (close: () => void) => ReactNode
}

export function Viewer({ label, close, events, children }: ViewerProps) {
  const { dialog, leave } = use_dialog(close, false)
  const go = () => {
    dialog.ref.current?.querySelectorAll('video').forEach((film) => film.pause())
    leave(close)
  }
  const beside = (event: MouseEvent<HTMLElement>) => {
    if (!(event.target as Element).closest('img, video, button')) go()
  }
  return createPortal(
    <dialog
      className="viewer"
      aria-label={label}
      {...events}
      {...dialog}
      onCancel={(event) => {
        event.preventDefault()
        go()
      }}
      onClick={beside}
    >
      {children(go)}
      <Button kind="close" className="viewer__close" aria-label="Close" onClick={go} />
    </dialog>,
    document.body,
  )
}

function Strip({ pictures, start }: { pictures: readonly Seen[]; start: number }) {
  const strip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = strip.current
    assert(element !== null, 'the strip is on the page')
    const watch = new ResizeObserver(() => {
      if (element.clientWidth === 0) return

      element.scrollLeft = start * element.clientWidth
      watch.disconnect()
    })
    watch.observe(element)
    return () => watch.disconnect()
  }, [start])
  return (
    <div className="viewer__strip" ref={strip}>
      {pictures.map((one, index) => (
        <div key={index} className="viewer__page">
          {one.gif ? (
            <GifPlayed gif={one.gif} still={one.url} width={one.width} height={one.height} />
          ) : (
            <img src={one.url} width={one.width} height={one.height} alt="" />
          )}
        </div>
      ))}
    </div>
  )
}

type PlayedProps = { gif: ShownGif; still: string; width: number; height: number }
type Size = { width: number; height: number }

function GifPlayed({ gif, still, width, height }: PlayedProps) {
  const whole = 'giphy' in gif ? gif_file(gif.giphy, 'whole') : null
  const [come, come_set] = useState<Size | null>(null)
  useEffect(() => {
    if (whole === null) return

    let gone = false
    const image = new Image()
    image.src = whole
    void image.decode().then(() => {
      if (!gone) come_set({ width: image.naturalWidth, height: image.naturalHeight })
    }, () => {})
    return () => {
      gone = true
    }
  }, [whole])
  const shown = 'giphy' in gif
    ? { src: come === null ? still : whole!, alt: 'GIF', ...(come ?? { width, height }) }
    : { src: gif.url, alt: `GIF, ${gif_length(gif.seconds)}`, width, height }
  return <img {...shown} />
}

function FilmPlayed({ video, poster }: { video: string; poster: string | null }) {
  const played = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    void played.current?.play().catch(() => {})
  }, [])
  return (
    <div className="viewer__page">
      <video ref={played} src={video} poster={poster ?? undefined} controls playsInline />
    </div>
  )
}
