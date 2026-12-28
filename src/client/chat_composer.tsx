// A single attachment slot stays beside the field, never over its text. Grown past one line,
// the words take the whole width, and the attachment and Send stand in a row beneath them.
// Typing never reaches the canvas shortcuts. Only a confirmed send clears the words.

import { field_lines_past_one, field_room } from './field_lines'
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { flushSync } from 'react-dom'
import { assert } from '../shared/assert'
import type { CropDraft } from '../shared/chat_crop'
import { address_matches, address_set, addressed_to } from '../shared/addressed'
import { agent_tint } from './agent_color'
import { AgentDisc } from './agent_disc'
import { ChatAttachment, use_attachment, type Attachment } from './chat_attachment'
import { use_voice, VoiceButton, VoicePill, VoiceTake, type Voice } from './chat_voice'
import { ChatScopeHost, TalkBoard } from './talk_board'
import { TalkDraft, use_talk_draft, type TalkDrafted } from './talk_card'
import { gif_held, gif_length } from './gif_held'
import { picture_among, pictures_among } from './picture_attach'
import { pictures_of } from './chat_delivery'
import { Waiting } from './chat_mine'
import type { ChatProps } from './chat_pane'
import { composer_ready } from './chat_state'
import { lift_presses } from './contacts'
import { film_length, video_among, type Arriving } from './chat_film'
import type { VideoRef } from '../shared/chat_video'
import { icon_film, icon_retry, icon_send } from './icons'
import { plain_text_focus, plain_text_line_break, use_plain_text } from './plain_text'
import { use_auto_chat, use_auto_send, use_chat_scope } from './use_auto_send'
import type { ChatScope } from './chat_scope'
import { use_scroll_ends } from './scroll_ends'
import { Button } from './button'
import { GifMoving, Fold, Grow, Presence } from './motion'

export const composer_field_id = 'chat-field'
const caption_id = 'chat-caption'

const lost_text = {
  draw:
    'Lost the computer. Your words are kept on this device. Send again when it is back: ' +
    'nothing is sent twice.',
  stage: 'The board has stopped. Your words are kept here until it is back.',
} as const

// While the chat records, the send that happens by itself may press its Send.
function use_sent_by_itself(voice: Voice, props: ChatProps, own_scope: ChatScope | null): void {
  const { composer } = props
  const board = useContext(TalkBoard)?.auto
  // Where no board says when, as on Home, this chat waits for its own microphone.
  const alone = board === undefined
  const own = use_auto_send(alone ? own_scope : null, undefined)
  use_auto_chat(own, props)
  const auto = alone ? own : board
  useEffect(() => {
    if (auto === null || !voice.recording || voice.raw) return

    const send = (picture: CropDraft | undefined, on: boolean) => {
      if (picture) composer.picture_add(picture)
      if (on) voice.send_on()
      else voice.send()
    }
    const { restart, close, keep } = voice
    auto.microphone = { send, restart, close, keep }
    return () => void (auto.microphone = null)
  })
}

export function use_composer_scope(session: string) {
  const host = useContext(ChatScopeHost)
  const board_scope = useContext(TalkBoard)?.scope
  const owned = use_chat_scope(host === undefined && board_scope === undefined ? session : null)
  const own = host !== undefined ? host : owned
  const scope = host !== undefined ? host : board_scope !== undefined ? board_scope : owned
  return { scope, own }
}

// The field, and what stands on it. What comes and goes beside it folds open and shut, and the
// names an @ calls up pop over it, as the attach menu does: the field never moves in a frame.
export function ChatComposer(props: ChatProps) {
  const composer = use_lane_names(props)
  const { composer_props, role, chat } = props
  const { scope, own } = use_composer_scope(composer_props.session)
  const ready = composer_ready(composer, composer_props)
  const attachment = use_attachment(props)
  const drop = use_picture_drop(attachment, composer.film.choose)
  const voice = use_voice(props, scope)
  const talk = use_talk_draft(props)
  use_sent_by_itself(voice, { ...props, composer }, own)
  const caption = caption_text(props) ?? talk.caption ?? voice.caption
  const matches = address_matches(composer.text, chat.agents)
  const named = { ...props, composer }
  const names = use_name_keys(named, matches)
  const send_key = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation()

    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return

    if (names.arrow(event)) return

    if (plain_text_line_break(event, composer.busy)) return

    if (event.shiftKey || event.altKey || (event.key !== 'Enter' && event.key !== 'Tab')) return

    // A name being typed is finished first: the message is sent by the next Enter.
    if (matches.length > 0 && !composer.busy) {
      event.preventDefault()
      return composer.change(address_set(composer.text, chat.agents, matches[names.marked]!))
    }

    if (event.key === 'Tab') return

    event.preventDefault()
    enter_send(talk, voice, ready ? composer.send : null)
  }
  const taken = talk.held !== null || talk.live
  const field = { captioned: !!caption, taken, onKeyDown: send_key, onPaste: drop.paste }

  return (
    <div className="chat__foot">
      <div className="chat__lane">
        <Fold open={!props.online && composer_props.linked}>
          <p className="chat__notice" role="status">
            {lost_text[role]}
          </p>
        </Fold>
        <Waiting {...props} />
        <TalkDraft talk={talk} />
        <div
          className="chat__composer"
          data-sketch={!!composer.selection}
          data-ready={ready}
          data-dropping={drop.over}
          onKeyDown={(event) => event.stopPropagation()}
          {...drop.events}
        >
          <Presence show={matches.length > 0}>
            <Agents {...named} matches={matches} marked={names.marked} />
          </Presence>
          <Held {...props} voice={voice} />
          <Plate {...named} attachment={attachment} last={{ voice, talk, ready }} field={field} />
        </div>
        <Fold open={!!caption}>
          {caption && <Caption text={caption} reload={caption === voice.caption && voice.reload} />}
        </Fold>
      </div>
    </div>
  )
}

function Caption({ text, reload }: { text: string; reload: (() => void) | false | null }) {
  return (
    <p id={caption_id} className="chat__caption" role="status">
      {text}
      {reload && (
        <Button kind="word" onClick={reload}>
          Reload
        </Button>
      )}
    </p>
  )
}

type PlateProps = ChatProps & {
  attachment: Attachment
  last: { voice: Voice; talk: TalkDrafted; ready: boolean }
  field: Pick<FieldProps, 'captioned' | 'taken' | 'onKeyDown' | 'onPaste'>
}

// The attachment, the field and the controls after it, in one row while the words fit one
// line beside them.
function Plate({ attachment, last, field, ...props }: PlateProps) {
  const mirror = useRef<HTMLSpanElement>(null)
  const grown = use_grown(mirror, props.composer.text)
  // How many controls beside the clip stand on the field's line while it is one: the unseen copy
  // of the words is as wide as the field is beside them.
  const beside = last_shown({ ...props, ...last })
  const trail = Number(beside.voice) + Number(beside.send) + Number(attachment.gifs)
  // Grown past a line, or by one, its height glides there.
  return (
    <>
      <Grow stands>
        <div
          className="chat__plate"
          data-grown={grown}
          style={{ '--trail': trail } as CSSProperties}
        >
          <ChatAttachment {...props} attachment={attachment} />
          <Field {...props} {...field} mirror={mirror} />
          <Last {...props} {...last} />
        </div>
      </Grow>
      <VoicePill voice={last.voice} />
    </>
  )
}

// Enter sends all that is held as one message: the takes from the canvas lead it, a recording
// still open, or the take being recorded, is ended and goes with it, and the words go under
// them.
function enter_send(talk: TalkDrafted, voice: Voice, words_send: (() => void) | null): void {
  if (talk.held !== null || talk.live) return talk_send(talk, voice)

  if (voice.capturing && !voice.unsendable) return voice.send()

  words_send?.()
}

// Takes go with a recording still open: it is ended and kept first, so all goes as one.
function talk_send(talk: TalkDrafted, voice: Voice): void {
  if (talk.blocked) return

  if (voice.capturing) return voice.kept_then(talk.send)

  talk.send()
}

// On a board with several agents, a name finished in the field chooses that agent's
// conversation: the name comes out of the words, and the chat turns to it with the words after
// the name. So an agent is still chosen from the keyboard, with @ or the arrow keys, and the
// field holds only words.
function use_lane_names({ composer, chat, lane, lane_set }: ChatProps): ChatProps['composer'] {
  if (lane === null) return composer

  const change = (text: string) => {
    const name = addressed_to(text, chat.agents)

    if (name === null) return composer.change(text)

    composer.carry(name, address_set(text, chat.agents, null))
    lane_set(name)
  }
  return { ...composer, change }
}

// The controls after the field. The microphone is there while a recording is open, and
// whenever one could be started: beside takes, a picture, shapes or typed words, and while the
// last message is on its way, never beside a recording already held. Send is there once there is
// something to go, and takes an open recording with everything else. A message on its way leaves
// nothing to go: were Send to stay until it had, the microphone would move under a finger.
type LastProps = ChatProps & { voice: Voice; talk: TalkDrafted; ready: boolean }

// The microphone stays beside words already typed, on one line or grown past it: a message to
// one agent begins with its name, and is spoken like any other. A recording begun first still
// takes any words typed while it is open, and stays there to be paused.
function last_shown({ composer, voice, talk }: LastProps) {
  const words = composer.text.trim() !== '' && !composer.busy
  const taken = talk.held !== null || talk.live
  // Rolling home after a flick, the button keeps its place until it is there; then Send takes it.
  const speakable = voice.ability !== 'none' && (voice.open || voice.away || !composer.voice)
  const filmed = !!composer.video || composer.film.arriving !== null
  const content =
    words ||
    taken ||
    (!!composer.voice && !voice.away) ||
    !!composer.selection ||
    !!composer.crop ||
    filmed ||
    // Sound being held brings no Send: it would come up under the finger, and the lift press it.
    (voice.open && !voice.raw)
  return { voice: speakable, send: content || !speakable }
}

function Last(props: LastProps) {
  const { voice, talk, ready } = props
  const taken = talk.held !== null || talk.live
  const shown = last_shown(props)
  const send = voice.capturing ? voice.send : props.composer.send
  const press = taken ? () => talk_send(talk, voice) : send
  const held_back = taken ? talk.blocked : voice.capturing ? voice.unsendable : !ready
  const button = useRef<HTMLButtonElement>(null)
  useLayoutEffect(
    () => (button.current === null ? undefined : lift_presses(button.current)),
    [shown.send],
  )
  return (
    <>
      {shown.voice && <VoiceButton voice={voice} />}
      {shown.send && (
        <Button
          ref={button}
          kind="send"
          className="chat__send"
          aria-label={voice.open && !taken ? 'Send recording' : 'Send'}
          disabled={held_back}
          onClick={press}
        >
          {icon_send}
        </Button>
      )}
    </>
  )
}

// What is held for the message, each in rows of its own above the field: the pictures, a video
// and a recording. Each folds open over the field as it is taken, and shut as it goes.
function Held(props: ChatProps & { voice: Voice }) {
  return (
    <>
      <PictureRows {...props} />
      <VideoTake composer={props.composer} />
      <VoiceTake voice={props.voice} />
    </>
  )
}

// The pictures held for this message, each in its own row: seen whole, and let go from
// there. One alone is named by its size; several are also numbered.
// More rows than fit are scrolled, so the field stays on the screen above a keyboard, and
// the row just added is brought into view.
function PictureRows({ composer }: ChatProps) {
  const pictures = composer.crop ? pictures_of(composer) : pictures_of(composer.pending ?? {})
  const count = pictures.length
  const held = use_scroll_ends<HTMLDivElement>('y', count)
  const rows = held.ref
  useEffect(() => {
    if (rows.current) rows.current.scrollTop = rows.current.scrollHeight
  }, [count, rows])

  return (
    <Fold open={count > 0}>
      <Grow stands>
        <div className="chat__takes scroll-ends" {...held.props}>
          {pictures.map((crop, index) => (
            <PictureRow key={index} composer={composer} crop={crop} index={index} count={count} />
          ))}
        </div>
      </Grow>
    </Fold>
  )
}

type PictureRowProps = Pick<ChatProps, 'composer'> & {
  crop: CropDraft
  index: number
  count: number
}

function PictureRow({ composer, crop, index, count }: PictureRowProps) {
  const gif = gif_held(crop)
  const size = gif ? gif_length(gif.seconds) : `${crop.width} × ${crop.height}`
  const what = gif ? 'GIF' : 'Picture'
  const label = count > 1 ? `${what} ${index + 1} of ${count}, ${size}` : `${what}, ${size}`
  const png = `data:image/png;base64,${(gif?.still ?? crop).png}`
  return (
    <div className="chat__take chat__take--picture" role="group" aria-label={label}>
      {gif ? <GifMoving url={gif.url} still={png} /> : <img src={png} alt="" />}
      <span className="chat__take-label">{label}</span>
      <Button
        kind="close"
        className="chat__take-remove"
        aria-label={gif ? 'Remove GIF' : 'Remove picture'}
        disabled={composer.busy}
        onClick={() => composer.without(() => composer.picture_remove(index))}
      />
    </div>
  )
}

// The message's video, in a row of its own as a picture's is: a frame of it where this browser
// can play it, how far it has gone to the Mac while it goes, and why it did not get there.
function VideoTake({ composer }: Pick<ChatProps, 'composer'>) {
  const video = composer.video ?? composer.pending?.video
  const shown = composer.film.arriving !== null || video !== undefined
  return <Fold open={shown}>{shown && <VideoRow composer={composer} video={video} />}</Fold>
}

type VideoProps = Pick<ChatProps, 'composer'> & { video: VideoRef | undefined }

function VideoRow({ composer, video }: VideoProps) {
  const { arriving, frame_of, retry, remove } = composer.film
  assert(arriving !== null || video !== undefined, 'a video row holds a video')
  const frame = arriving ? arriving.frame : frame_of(video!.sha256)
  const failed = arriving?.state === 'failed'
  return (
    <div
      className="chat__take chat__take--picture chat__take--video"
      role="group"
      aria-label="Video"
      data-state={arriving?.state ?? 'kept'}
    >
      <span className="chat__film">
        {frame && <img src={frame} alt="" />}
        <span className="chat__film-mark">{icon_film}</span>
      </span>
      <span className="chat__take-label" role={failed ? 'alert' : undefined}>
        {film_label(arriving, video)}
      </span>
      {arriving?.state === 'arriving' && (
        <progress className="chat__film-sent" max={1} value={arriving.progress} aria-label="Sent" />
      )}
      {failed && (
        <Button
          kind="icon"
          className="chat__take-again"
          aria-label="Send video again"
          onClick={retry}
        >
          {icon_retry}
        </Button>
      )}
      <Button
        kind="close"
        className="chat__take-remove"
        aria-label="Remove video"
        disabled={composer.busy}
        onClick={() => composer.without(remove)}
      />
    </div>
  )
}

function film_label(arriving: Arriving | null, video: VideoRef | undefined): string {
  if (arriving?.state === 'failed') return arriving.message

  if (arriving) return `Video, ${Math.round(arriving.progress * 100)}%`

  return video?.seconds === undefined ? 'Video' : `Video, ${film_length(video.seconds)}`
}

// The arrow keys choose among the names. With the list open, Down and Up move the mark that
// Enter takes; in an empty field they open the list, so an agent is chosen without typing @.
function use_name_keys({ composer, chat }: ChatProps, matches: readonly string[]) {
  const [mark, mark_set] = useState(0)
  const count = matches.length
  const marked = count === 0 ? 0 : Math.min(mark, count - 1)
  useEffect(() => {
    if (count === 0) mark_set(0)
  }, [count])
  const arrow = (event: KeyboardEvent<HTMLDivElement>): boolean => {
    const by = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    const plain = !(event.shiftKey || event.altKey || event.metaKey || event.ctrlKey)
    const opens = count === 0 && composer.text === '' && chat.agents.length > 1

    if (by === 0 || !plain || composer.busy || (count === 0 && !opens)) return false

    event.preventDefault()

    if (opens) {
      mark_set(0)
      composer.change('@')
    } else {
      mark_set((marked + by + count) % count)
    }
    return true
  }
  return { marked, arrow }
}

// The names an @ being typed could still become, as a list standing on the field, narrowed
// to what is typed. Enter takes the one marked, and a press takes the one pressed.
type AgentsProps = ChatProps & { matches: readonly string[]; marked: number }

function Agents({ chat, composer, matches, marked }: AgentsProps) {
  const choose = (name: string) => {
    composer.change(address_set(composer.text, chat.agents, name))
    const field = document.getElementById(composer_field_id)

    if (field !== null) plain_text_focus(field)
  }
  return (
    <div className="chat__agents" role="group" aria-label="Send to" data-typing="true">
      {matches.map((name, index) => (
        <Button
          kind="row"
          key={name}
          className="chat__mention"
          data-next={index === marked}
          disabled={composer.busy}
          style={agent_tint(name, chat.agents)}
          onClick={() => choose(name)}
        >
          <AgentDisc name={name} agents={chat.agents} />
          {name}
        </Button>
      ))}
    </div>
  )
}

type FieldProps = ChatProps & {
  captioned: boolean

  // A take from the canvas is held: it can go as it is, or with a line under it.
  taken: boolean
  mirror: RefObject<HTMLSpanElement>
  onPaste: (event: ClipboardEvent<HTMLDivElement>) => void
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void
}

// The field is a box of plain words, not a form control, so Chrome on the iPhone lays no bar
// of passwords and cards over its keyboard (`plain_text.ts`). It is as tall as its words; its
// hint stands in it while there are none.
function Field(props: FieldProps) {
  const { composer, composer_props, captioned, mirror, onPaste, onKeyDown } = props
  const box = use_plain_text(composer.text, composer.change, composer.busy)
  const disabled = !composer_props.linked || !composer.readable
  const hint = props.taken ? 'Add a line, or just send' : field_hint(props)
  return (
    <div className="chat__field-box">
      <span ref={mirror} className="chat__mirror" aria-hidden="true" />
      {composer.text === '' && (
        <span className="chat__hint" aria-hidden="true">
          {hint}
        </span>
      )}
      <div
        {...box}
        id={composer_field_id}
        className="chat__field"
        role="textbox"
        aria-multiline="true"
        aria-label="Message to agent"
        aria-placeholder={hint}
        aria-describedby={captioned ? caption_id : undefined}
        aria-readonly={composer.busy}
        aria-disabled={disabled}
        contentEditable={disabled ? false : 'plaintext-only'}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
      />
    </div>
  )
}

// Grown past one line beside the controls, the words take the well's whole width. Whether
// they still fit one line there is worked out from the words with Pretext (`field_lines.ts`):
// no copy of them is laid out on the page. The unseen mirror only says how wide the field is
// beside the controls, whichever layout is showing, so the two never take turns. Its width is
// read as the words change, as Send comes in beside them in that same change, and again
// whenever it changes; the layout changes before the words are drawn.
function use_grown(mirror: RefObject<HTMLSpanElement>, words: string): boolean {
  const [grown, grown_set] = useState(false)
  const latest = useRef(words)
  latest.current = words
  const measured = () => {
    const copy = mirror.current
    return copy !== null && field_lines_past_one(latest.current, field_room(copy))
  }
  useLayoutEffect(() => grown_set(measured()), [words])
  useLayoutEffect(() => {
    const copy = mirror.current

    if (copy === null) return

    const observer = new ResizeObserver(() => flushSync(() => grown_set(measured())))
    observer.observe(copy)
    // Measured in a face still loading, the words would be counted in another.
    void document.fonts?.ready.then(() => grown_set(measured()))
    return () => observer.disconnect()
  }, [mirror.current])
  return grown
}

// A picture or a video pasted into the field or dropped on the composer is attached, as one
// chosen from the menu is. Words pasted are words: only a clipboard that holds an image or a
// video is taken.
function use_picture_drop(attachment: Attachment, film: (video: File) => void) {
  const [over, over_set] = useState(false)
  const carries_file = (event: DragEvent) => event.dataTransfer.types.includes('Files')
  const taken = (files: FileList) => {
    const video = video_among(files)

    if (video !== null && !attachment.blocked) film(video)

    void attachment.chosen(pictures_among(files))
  }
  const paste = (event: ClipboardEvent<HTMLDivElement>) => {
    const files = event.clipboardData.files
    const held = picture_among(files) ?? video_among(files)

    // A spreadsheet or a slide copies its words with a picture of them: the words are meant.
    if (held === null || event.clipboardData.getData('text/plain') !== '') return

    event.preventDefault()
    taken(files)
  }
  const events = {
    onDragOver: (event: DragEvent) => {
      if (!carries_file(event) || attachment.blocked) return

      event.preventDefault()
      over_set(true)
    },
    onDragLeave: () => over_set(false),
    onDrop: (event: DragEvent) => {
      over_set(false)

      if (!carries_file(event)) return

      event.preventDefault()
      taken(event.dataTransfer.files)
    },
  }
  return { over, paste, events }
}

// The field's hint holds none of the person's own words: no agent's name and no board's title.
// The iPad's keyboard reads a field's hint for what it is for, and a hint naming an agent called
// Phone, or a board called Contacts, has it offer the person's own phone numbers or addresses
// over the field, whatever autocomplete says. The chip at the head says whom it goes to.
function field_hint(props: ChatProps): string {
  const { composer, online, chat, actions } = props
  const linked = props.linked || props.linked_asking
  if (!online) return 'Reconnect to the computer to chat here'

  if (!linked && actions && chat.startable.length > 0) return 'Start an agent to chat here'

  if (!linked) return 'Link an agent on the computer to chat here'

  if (!composer.readable) return 'Cannot read this board’s draft. Check the chat.'

  return 'Message'
}

function caption_text({ composer, linked, linked_asking }: ChatProps): string | null {
  if (composer.refusal !== null) return `Not sent: ${composer.refusal}`

  if (!composer.stored) return 'This device cannot keep the draft. It stays while open.'

  // On its way, the thread says so: a line here would move the microphone as the message lands.
  if (composer.pending !== null && !composer.busy) return 'One message is waiting above.'

  if (!linked && !linked_asking) return 'Nothing is sent and nothing is queued for later.'

  return null
}
