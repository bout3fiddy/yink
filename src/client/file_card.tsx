// A file an agent shares, shown as what it is. On the canvas a PDF is a card: a page, its name,
// its kind and size, and Download, always in sight. The same parts make its line in the answer
// that pins it and its row in the list of the board's files (`board_files.tsx`). The record
// stays tldraw's geo shape with the file in its meta (`shared/artifact.ts`): a picture of the
// drawing, an older screen and an agent still read its name as words in a card.

import './file_card.css'
import { useContext, type ReactNode } from 'react'
import { HTMLContainer, resizeBox, useEditor, type TLGeoShape, type TLResizeInfo } from 'tldraw'
import { assert } from '../shared/assert'
import { pdf_hash, pdf_type } from '../shared/artifact'
import {
  data_bound_read,
  data_meta_problem,
  data_widget_newer,
  data_widget_read,
} from '../shared/data_feed'
import { CardGeoShapeUtil } from './card_geo'
import { download_for, type Download } from './download'
import { use_features } from './features_data'
import {
  file_download,
  file_download_stop,
  file_size,
  use_file_state,
  type FileState,
} from './file_downloads'
import { icon_check_small, icon_download, icon_retry } from './icons'
import { LiveComponent, live_min } from './live_component'
import { DamagedBlock, DataBoundShape, DataWidgetShape, WidgetNewer } from './data_widgets'
import { TalkBoard } from './talk_board'
import { Button } from './button'

export class FileGeoShapeUtil extends CardGeoShapeUtil {
  override onResize(shape: TLGeoShape, info: TLResizeInfo<TLGeoShape>) {
    const next = super.onResize(shape, info)
    if (shape.meta.live === undefined) return next
    const { x, y, props } = resizeBox(info.initialShape, info, live_min)
    return { x, y, props: { ...next.props, w: props.w, h: props.h } }
  }

  override canEdit(shape: TLGeoShape) {
    return (
      shape.meta.live === undefined &&
      shape.meta.widget === undefined &&
      shape.meta.bind === undefined &&
      super.canEdit(shape)
    )
  }

  override component(shape: TLGeoShape) {
    const drawn = super.component(shape)

    if (data_widget_newer(shape.meta)) return <WidgetNewer shape={shape} />
    const widget = data_widget_read(shape.meta)
    if (widget !== null) return <DataWidgetShape shape={shape} meta={widget} drawn={drawn} />
    const bound = data_bound_read(shape.meta)
    if (bound !== null) return <DataBoundShape shape={shape} meta={bound} drawn={drawn} />
    if (shape.meta.widget !== undefined || shape.meta.bind !== undefined) {
      const problem = data_meta_problem(shape.meta)
      if (problem !== null) return <DamagedBlock shape={shape} problem={problem} />
    }
    if (shape.meta.live !== undefined) return <LiveComponent shape={shape} drawn={drawn} />
    if (pdf_hash(shape) === null) return drawn

    return <FileCardOr shape={shape} drawn={drawn} />
  }
}

function FileCardOr({ shape, drawn }: { shape: TLGeoShape; drawn: ReactNode }) {
  const editor = useEditor()
  const board = useContext(TalkBoard)
  const flags = use_features()
  const file = board === null ? null : download_for(editor, board.session, shape)

  if (flags?.files !== true || file === null) return drawn

  return (
    <HTMLContainer className="file-card" style={{ width: shape.props.w, height: shape.props.h }}>
      <FileGlyph type={file.type} />
      <div className="file-card__words">
        <span className="file-card__name">{file_title(file)}</span>
        <FileSaid file={file} />
        <FileActions file={file} />
      </div>
    </HTMLContainer>
  )
}

// The name a person reads: the file's own, without its extension, which the kind says.
export function file_title(file: Download): string {
  const dot = file.name.lastIndexOf('.')
  return dot > 0 ? file.name.slice(0, dot) : file.name
}

export function file_kind(type: string): string {
  if (type === pdf_type) return 'PDF'

  return type.startsWith('image/') ? 'Picture' : 'Video'
}

// What the file is, or how its download stands when that has something to say.
export function FileSaid({ file, where }: { file: Download; where?: string }) {
  const state = use_file_state(file)
  const said =
    state.kind === 'failed'
      ? state.message
      : [file_kind(file.type), file_size(file.bytes), where].filter(Boolean).join(', ')
  return (
    <span className="file-card__said" role="status">
      {said}
    </span>
  )
}

// A small likeness of the file: a page for a PDF, a hill for a picture, a play mark for a video.
export function FileGlyph({ type, small }: { type: string; small?: boolean }) {
  const kind = file_kind(type)
  return (
    <span
      className="file-glyph"
      data-kind={kind}
      data-small={small || undefined}
      aria-hidden="true"
    >
      {kind === 'PDF' && (
        <>
          <i className="file-glyph__rule" />
          <i className="file-glyph__head" />
          <i className="file-glyph__head file-glyph__head--short" />
          <i className="file-glyph__line" />
          <i className="file-glyph__line" />
          <i className="file-glyph__line file-glyph__line--short" />
          {!small && <b className="file-glyph__tag">PDF</b>}
        </>
      )}
      {kind === 'Picture' && (
        <svg viewBox="0 0 26 18" width="60%">
          <path d="M1 17 9 7l6 7 4-4 6 7z" fill="currentColor" />
          <circle cx="19" cy="4" r="3" className="file-glyph__sun" />
        </svg>
      )}
      {kind === 'Video' && (
        <svg viewBox="0 0 12 14" width="30%">
          <path d="M1 1l10 6-10 6z" fill="currentColor" />
        </svg>
      )}
    </span>
  )
}

// Download, and what follows a press: the percent with Stop, Save when the browser wants one
// more press, a tick when it is done, Try again when it stopped.
export function FileActions({ file }: { file: Download }) {
  const state = use_file_state(file)
  const events = use_press_kept()
  const name = file_title(file)
  return (
    <span className="file-actions" {...events}>
      <FileAction state={state} file={file} name={name} />
      {state.kind === 'loading' && (
        <Button
          kind="quiet"
          className="file-actions__word"
          onClick={() => file_download_stop(file)}
        >
          Stop
        </Button>
      )}
    </span>
  )
}

function FileAction({ state, file, name }: { state: FileState; file: Download; name: string }) {
  const start = () => void file_download(file)

  switch (state.kind) {
    case 'idle':
      return (
        <ActionWord icon={icon_download} word="Download" label={'Download ' + name} press={start} />
      )
    case 'waiting':
      return <ActionWord icon={icon_download} word="Save" label={'Save ' + name} press={start} />
    case 'failed':
      return (
        <ActionWord icon={icon_retry} word="Try again" label={'Download ' + name} press={start} />
      )
    case 'loading':
      return (
        <span className="file-actions__state">
          <FileRing percent={state.percent} />
          Downloading, {state.percent}%
        </span>
      )
    case 'done':
      return (
        <span className="file-actions__state">
          <span className="file-actions__tick">{icon_check_small}</span>
          Downloaded
        </span>
      )
  }
}

function ActionWord(props: { icon: ReactNode; word: string; label: string; press: () => void }) {
  return (
    <Button
      kind="action"
      className="file-actions__word"
      aria-label={props.label}
      onClick={props.press}
    >
      {props.icon}
      {props.word}
    </Button>
  )
}

export function FileRing({ percent }: { percent: number }) {
  assert(percent >= 0 && percent <= 100, 'a percent is of the whole')
  const turn = 2 * Math.PI * 9
  return (
    <svg className="file-ring" width={20} height={20} viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" className="file-ring__track" />
      <circle
        cx="12"
        cy="12"
        r="9"
        className="file-ring__done"
        strokeDasharray={`${(turn * percent) / 100} ${turn}`}
        transform="rotate(-90 12 12)"
      />
    </svg>
  )
}

// A press on the card's words is the card's: the canvas would select the shape, pan, or turn a
// finger's touchend into nothing. Inside the chat or a list there is no canvas to keep it from.
function use_press_kept() {
  const editor = useContext(TalkBoard)?.editor ?? null
  const handled = editor?.markEventAsHandled

  if (!handled) return {}

  return {
    onPointerDown: handled,
    onPointerUp: handled,
    onTouchStart: handled,
    onTouchEnd: handled,
  }
}

// Download in a line of a list or an answer, where the words beside it say how it stands: an
// icon alone, 44 round, named aloud.
export function FileIconAction({ file }: { file: Download }) {
  const state = use_file_state(file)
  const events = use_press_kept()
  const name = file_title(file)
  const start = () => void file_download(file)
  const shown = icon_action(state)
  const label =
    state.kind === 'loading'
      ? 'Stop downloading ' + name
      : state.kind === 'waiting'
        ? 'Save ' + name
        : 'Download ' + name
  const press = state.kind === 'loading' ? () => file_download_stop(file) : start
  return (
    <Button
      kind="icon"
      className="file-icon-action"
      aria-label={label}
      disabled={state.kind === 'done'}
      onClick={press}
      {...events}
    >
      {shown}
    </Button>
  )
}

function icon_action(state: FileState): ReactNode {
  switch (state.kind) {
    case 'loading':
      return <FileRing percent={state.percent} />
    case 'done':
      return icon_check_small
    case 'failed':
      return icon_retry
    case 'idle':
    case 'waiting':
      return icon_download
  }
}

// What the file is, or how its download stands, for a line beside an icon alone.
export function FileLineSaid({ file, where }: { file: Download; where?: string }) {
  const state = use_file_state(file)

  if (state.kind === 'loading') {
    return (
      <span className="file-card__said" role="status">
        Downloading, {state.percent}%
      </span>
    )
  }

  if (state.kind === 'waiting') {
    return (
      <span className="file-card__said" role="status">
        Ready: press again to save
      </span>
    )
  }

  if (state.kind === 'done') {
    return (
      <span className="file-card__said" role="status">
        Downloaded
      </span>
    )
  }

  return <FileSaid file={file} where={where} />
}
