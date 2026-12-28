import './chat_attachment.css'
import { AssertionError } from '../shared/assert'
import { useRef, useState } from 'react'
import { useValue } from 'tldraw'
import { Paperclip } from '@phosphor-icons/react/dist/csr/Paperclip'
import { Crop } from '@phosphor-icons/react/dist/csr/Crop'
import { Selection } from '@phosphor-icons/react/dist/csr/Selection'
import { Image } from '@phosphor-icons/react/dist/csr/Image'
import { picture_draft, pictures_among, PictureError } from './picture_attach'
import { use_features } from './features_data'
import { gif_draft, gif_found } from './gif_held'
import { GifPicker } from './gif_search'
import { video_among } from './chat_film'
import { CropDialog } from './crop_dialog'
import { selection_preview } from './crop_capture'
import { pictures_count_max, type CropDraft } from '../shared/chat_crop'
import type { GifGiphy } from '../shared/gif_giphy'
import { pictures_full, pictures_of, selection_capture, SendError } from './chat_delivery'
import { icon_delete } from './icons'
import { Presence } from './motion'
import { use_popover } from './popover'
import { plain_text_focus } from './plain_text'
import type { ChatProps } from './chat_pane'
import { Button } from './button'

export type Attachment = ReturnType<typeof use_attachment>

// Once a panel has gone, the keyboard is where it was: in the words being written, or at the
// button. Someone at the words by the time this frame comes keeps them.
function focus_return(root: HTMLElement | null, editing: boolean): void {
  const field = root?.closest('.chat__composer')?.querySelector<HTMLElement>('.chat__field')

  if (editing) return field ? plain_text_focus(field) : undefined

  if (field && document.activeElement === field) return

  root?.querySelector('button')?.focus({ preventScroll: true })
}

export function use_attachment(props: ChatProps) {
  const { composer, composer_props } = props
  const { editor, session } = composer_props
  const [panel, show] = useState<'menu' | 'inspect' | 'crop' | null>(null)
  const [error, fail] = useState('')
  const gifs = use_features()?.gifs === true
  const root = useRef<HTMLDivElement>(null)
  const ticket = useRef(0)
  const editing = useRef(false)
  const count = useValue('attachable shapes', () => editor?.getSelectedShapeIds().length ?? 0, [
    editor,
  ])
  const { attached, picture, label, pictures_count } = attached_read(composer, count)
  const close = () => {
    ticket.current++
    show(null)
    fail('')
  }
  const finish = () => {
    close()
    requestAnimationFrame(() => focus_return(root.current, editing.current))
  }
  const gone = () => void ticket.current++
  use_popover(panel === 'menu' || panel === 'inspect', root, { close, finish, gone })
  const select = async () => {
    if (!editor) return

    // Shapes go without a recording, and one that waits is not thrown away for them.
    if (composer.voice) return fail('Send or remove the recording before attaching shapes.')

    const current = ++ticket.current

    try {
      const selection = selection_capture(editor, session)
      const preview = await selection_preview(editor, selection)

      if (ticket.current !== current) return

      composer.attach({ selection, preview })
      finish()
    } catch (e) {
      if (e instanceof AssertionError) throw e

      if (ticket.current === current) fail(e instanceof Error ? e.message : 'Cannot attach shapes.')
    }
  }

  // Why a picture was not attached, said where the next choice is made.
  const refuse = (message: string) => {
    fail(message)
    show(attached ? 'inspect' : 'menu')
  }
  const room = pictures_count_max - pictures_count
  const picking = use_picture(props, ticket, { fail, finish, refuse, room, gifs })
  const toggle = () => {
    if (panel) return finish()

    editing.current = document.activeElement?.id === 'chat-field'

    // The Mac's screen only watches the canvas: a picture is all it has to attach.
    if (!attached && props.role !== 'draw') return picking.pick()

    show(attached ? 'inspect' : 'menu')
  }
  const state = { panel, root, show, finish, attached, label, toggle, picture, count }
  return { ...state, gifs, editing, select, error, full: room <= 0, pictures_count, ...picking }
}

// What is attached, as the button shows and names it.
function attached_read(composer: ChatProps['composer'], count: number) {
  const { selection } = composer

  // A message on its way has taken its pictures with it, and shows them in the thread.
  const pictures = pictures_of(composer)
  const crop = pictures[0]
  const shapes = selection?.ids.length ?? count
  const picture = crop ? `data:image/png;base64,${crop.png}` : composer.preview
  const label = !crop
    ? `${shapes} selected ${shapes === 1 ? 'shape' : 'shapes'}`
    : pictures.length > 1
      ? `${pictures.length} pictures`
      : `Picture, ${crop.width} × ${crop.height}`
  return { attached: !!selection || !!crop, picture, label, pictures_count: pictures.length }
}

// What a message carries for a chosen file: of a GIF that moves, all its frames in order.
async function file_draft(file: File, session: string, gifs: boolean): Promise<CropDraft> {
  const moving = gifs && file.type === 'image/gif' ? await gif_draft(file, session) : null
  return moving ?? picture_draft(file, session)
}

type PicturePanel = {
  fail: (text: string) => void
  finish: () => void
  refuse: (text: string) => void
  room: number
  gifs: boolean
}

// A picture from this device: a screenshot, a photo, a file. The system's own picker opens,
// and what it returns is fitted and attached; the menu opens to say why if it cannot be.
function use_picture(
  { composer, composer_props }: ChatProps,
  ticket: React.MutableRefObject<number>,
  panel: PicturePanel,
) {
  const file = useRef<HTMLInputElement>(null)
  const [active, prepare] = useState<number | null>(null)
  const preparing = active !== null
  // A picture may be attached while a recording is made or held: they go as one message.
  const blocked =
    !composer.readable || composer.busy || !!composer.pending || !composer_props.linked

  // One more picture, or the reason the message cannot carry it.
  const add = (picture: CropDraft) => {
    try {
      composer.picture_add(picture)
      panel.finish()
    } catch (e) {
      if (!(e instanceof SendError)) throw e

      panel.refuse(e.message)
    }
  }
  // Several may be chosen at once: as many as the message has room for are attached, in the
  // order chosen, and the menu says why the rest were not.
  const chosen = async (picked: readonly File[]) => {
    if (picked.length === 0 || blocked || preparing) return

    if (panel.room <= 0) return panel.refuse(pictures_full)

    const current = ++ticket.current
    prepare(current)
    panel.fail('')

    try {
      for (const one of picked.slice(0, panel.room)) {
        const draft = await file_draft(one, composer_props.session, panel.gifs)

        if (ticket.current !== current) return

        composer.picture_add(draft)
      }

      if (picked.length > panel.room) return panel.refuse(pictures_full)

      panel.finish()
    } catch (e) {
      if (!(e instanceof PictureError) && !(e instanceof SendError)) throw e

      if (ticket.current === current) panel.refuse(e.message)
    } finally {
      prepare((owner) => owner === current ? null : owner)
    }
  }
  const free = !blocked && !preparing && panel.room > 0
  const found = (image: HTMLImageElement, giphy: GifGiphy) =>
    giphy_add(ticket, free ? () => gif_found(image, composer_props.session, giphy) : null, add)

  // A video goes to the board at once, and is held for the message as it arrives.
  const filmed = (picked: File) => {
    if (blocked) return

    composer.film.choose(picked)
    panel.finish()
  }
  const pick = () => file.current?.click()
  return { file, pick, chosen, found, filmed, add, preparing, blocked }
}

// One found on Giphy is on this page already, so nothing says that it is on its way. False when it
// is not in the message.
async function giphy_add(
  ticket: React.MutableRefObject<number>,
  draw: (() => Promise<CropDraft | null>) | null,
  add: (picture: CropDraft) => void,
): Promise<boolean> {
  const current = ++ticket.current
  const draft = draw && await draw()

  if (draft === null || ticket.current !== current) return false

  add(draft)
  return true
}

// A picture held for the message is seen in its own row: on the button the clip stays a clip.
export function ChatAttachment(props: ChatProps & { attachment: Attachment }) {
  return (
    <>
      <Attach {...props} />
      <GifButton attachment={props.attachment} />
    </>
  )
}

// The GIF button stands beside the clip, and its small panel over the field. It is no part of the
// clip's own box, which holds the keyboard back: words are typed in the panel.
function GifButton({ attachment }: { attachment: Attachment }) {
  const { gifs, found: take, editing, blocked, preparing, full } = attachment

  if (!gifs) return null

  return <GifPicker {...{ take, editing, focus_return }} disabled={blocked || preparing || full} />
}

// The button's face: the shapes attached, as a small picture where there is one, else a clip.
function Face({ picture, shapes }: { picture: string | undefined; shapes: boolean }) {
  if (picture) return <img alt="" src={picture} />

  return shapes ? <Selection weight="regular" /> : <Paperclip weight="regular" />
}

function Attach(props: ChatProps & { attachment: Attachment }) {
  const { composer, composer_props, role, attachment } = props
  const { editor, session } = composer_props
  const { root, panel, show, finish, attached, label, toggle, picture, count, select } = attachment
  const { error, file, pick, chosen, preparing, blocked, add, full, pictures_count } = attachment
  const { gifs } = attachment

  return (
    <div ref={root} className="attachment" onMouseDown={(e) => e.preventDefault()}>
      <PictureInput file={file} chosen={chosen} filmed={attachment.filmed} />
      <Button
        kind="icon"
        className="chat__add"
        aria-pressed={attached}
        aria-expanded={!!panel}
        aria-label={attached ? `Inspect attachment: ${label}` : 'Add attachment'}
        aria-busy={preparing}
        disabled={blocked || preparing}
        aria-haspopup={attached ? 'dialog' : 'menu'}
        onClick={toggle}
      >
        <Face
          picture={pictures_count === 0 ? picture : undefined}
          shapes={attached && pictures_count === 0}
        />
      </Button>
      <Presence show={panel === 'menu'}>
        <Choices
          canvas={role === 'draw'}
          count={count}
          label={label}
          select={select}
          error={error}
          crop={() => show('crop')}
          picture={pick}
          gifs={gifs}
        />
      </Presence>
      <Presence show={panel === 'inspect'}>
        <Inspect
          picture={picture}
          label={label}
          error={error}
          more={
            pictures_count > 0 && {
              full,
              several: pictures_count > 1,
              crop: role === 'draw' && (() => show('crop')),
              pick,
            }
          }
          remove={() => {
            composer.attach({})
            finish()
          }}
        />
      </Presence>
      {panel === 'crop' && editor && (
        <CropDialog
          editor={editor}
          session={session}
          finish={(crop) => (crop ? add(crop) : finish())}
        />
      )}
    </div>
  )
}

type PictureInputProps = {
  file: React.RefObject<HTMLInputElement>
  chosen: (picked: readonly File[]) => Promise<void>
  filmed: (picked: File) => void
}

// The device's own library offers its pictures and its videos side by side, several at once:
// the pictures go with one video, as a message carries them.
function PictureInput({ file, chosen, filmed }: PictureInputProps) {
  return (
    <input
      ref={file}
      type="file"
      accept="image/*,video/*"
      multiple
      className="attachment__file"
      tabIndex={-1}
      aria-label="Picture or video to attach"
      onChange={(e) => {
        const pictures = pictures_among(e.target.files)
        const video = video_among(e.target.files)
        e.target.value = ''

        if (video !== null) filmed(video)

        void chosen(pictures)
      }}
    />
  )
}

type InspectProps = {
  picture: string | undefined
  label: string
  error: string
  remove: () => void

  // With pictures attached, the ways to add one more, or that the message is full.
  more:
    | false
    | {
        full: boolean
        several: boolean
        crop: false | (() => void)
        pick: () => void
      }
}

function Inspect(props: InspectProps) {
  const { more, error } = props
  return (
    <div className="attachment__inspect" role="dialog" aria-label="Attachment">
      {props.picture && <img src={props.picture} alt="Attachment preview" />}
      <span>{props.label}</span>
      {more && !more.full && more.crop && (
        <Button kind="row" onClick={more.crop}>
          <Crop weight="regular" /> Crop another area
        </Button>
      )}
      {more && !more.full && (
        <Button kind="row" onClick={more.pick}>
          <Image weight="regular" /> Add another picture
        </Button>
      )}
      {error && <span role="alert">{error}</span>}
      {!error && more && more.full && <span>{pictures_full}</span>}
      <Button kind="row" aria-label="Remove attachment" onClick={props.remove}>
        {icon_delete} {more && more.several ? 'Remove all' : 'Remove'}
      </Button>
    </div>
  )
}

type ChoicesProps = {
  canvas: boolean
  count: number
  label: string
  error: string
  select: () => void
  crop: () => void
  picture: () => void

  // Whether a GIF moves in the chat, and is worth its name here.
  gifs: boolean
}

function Choices({ canvas, count, label, error, select, crop, picture, gifs }: ChoicesProps) {
  return (
    <div className="attachment__menu" role="menu" aria-label="Attach">
      {canvas && (
        <Button kind="row" role="menuitem" disabled={!count} onClick={select}>
          <span className="attachment__tile">
            <Selection weight="regular" />
          </span>
          <span className="attachment__what">
            {count ? label : 'Select shapes'}
            <small>Editable, as drawn</small>
          </span>
        </Button>
      )}
      {canvas && (
        <Button kind="row" role="menuitem" onClick={crop}>
          <span className="attachment__tile">
            <Crop weight="regular" />
          </span>
          <span className="attachment__what">
            Crop an area<small>A picture of what you see</small>
          </span>
        </Button>
      )}
      <Button kind="row" role="menuitem" onClick={picture}>
        <span className="attachment__tile">
          <Image weight="regular" />
        </span>
        <span className="attachment__what">
          Add a picture
          <small>
            {gifs ? 'A screenshot, photo, GIF or video' : 'A screenshot, photo or video'}
          </small>
        </span>
      </Button>
      {error && <span role="alert">{error}</span>}
    </div>
  )
}
