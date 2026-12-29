import './live_component.css'
import {
  lazy, Suspense, useContext, useLayoutEffect, useRef, useState, type ReactNode,
} from 'react'
import { HTMLContainer, toRichText, useEditor, useValue, type TLGeoShape } from 'tldraw'
import { shape_is_guest } from '../shared/multiplayer'
import { Button } from './button'
import { use_features } from './features_data'
import { icon_import, icon_play, icon_stop } from './icons'
import { LiveBoard, LiveReader } from './live_board'
import { live_frame, live_source_bytes_max, live_source_too_large } from './live_frame'
import {
  live_clip, live_source_shown_code_points_max,
} from './live_frame_messages'
import {
  current_file, live_count_max, read_source, same_file, type LiveSession, type Run, type Source,
} from './live_session'

// A smaller imported shape keeps its native file label until resized.
export const live_min = { minWidth: 260, minHeight: 140 }

const LiveEditor = lazy(() => import('./live_editor'))
const stale = 'The source changed. Check the latest version before trying again.'

export function LiveComponent({ shape, drawn }: { shape: TLGeoShape; drawn: ReactNode }) {
  const session = useContext(LiveBoard)
  const reader = useContext(LiveReader)
  const file = read_source(shape.meta.live)
  const editor = useEditor()
  const features = use_features()
  const available = useValue('component on the board', () =>
    !editor.isShapeOrAncestorLocked(shape) && !editor.isShapeHidden(shape) &&
    editor.isShapeInPage(shape), [editor, shape])
  if (!file || !available || shape_is_guest(shape)) return drawn
  if (shape.props.w < live_min.minWidth || shape.props.h < live_min.minHeight) return drawn
  if (session) return <ComponentBody shape={shape} session={session} file={file} />
  if (!reader || features?.components !== true) return drawn
  return <ReadOnlySource shape={shape} file={file} />
}

function ReadOnlySource({ shape, file }: { shape: TLGeoShape; file: Source }) {
  const handled = useEditor().markEventAsHandled
  return (
    <HTMLContainer
      className="live-component"
      style={{ width: shape.props.w, height: shape.props.h }}
      onPointerDown={handled} onPointerUp={handled} onTouchStart={handled} onTouchEnd={handled}
    >
      <div className="live-component__head">
        <span title={file.name}>{file.name}</span>
      </div>
      <pre className="live-source" data-live-control=""
        style={{ overflow: 'auto' }}>{file.source}</pre>
    </HTMLContainer>
  )
}

type Props = { shape: TLGeoShape; file: Source; session: LiveSession }

function ComponentBody({ shape, file, session }: Props) {
  const editor = useEditor()
  const { id } = shape
  const picker = useRef<HTMLInputElement>(null)
  const [issue, report] = useState('')
  const request = useRef(0)
  const opened = useRef<Source>()
  const { runs, focus } = useValue('live view', () => session.state.get(), [session])
  const run = runs.get(id)
  const active = focus?.id === id
  const editing = active && focus.mode === 'code'
  useLayoutEffect(() => () => {
    request.current++
    session.stop(id)
  }, [session, id])
  const done = () => {
    session.focus(null)
    editor.getContainer().focus({ preventScroll: true })
  }
  const code = () => {
    session.stop(id)
    editor.markHistoryStoppingPoint('Edit component')
    session.focus({ id, mode: 'code' })
  }
  const play = () => {
    request.current++
    if (!current_file(editor, id, file)) return report(stale)
    report('')
    if (!session.play(id, file)) report('Stop another preview first. Limit ' + live_count_max + '.')
  }
  const save = (next: Source, before = file.source) => {
    const original = before === file.source.replace(/\r\n?/g, '\n')
    const expected = original ? file : { ...file, source: before }
    const current = current_file(editor, id, expected)
    if (!current || !read_source(next)) return report(stale)
    report('')
    editor.updateShape(file_change(current, file, next))
  }
  const handled = editor.markEventAsHandled
  return (
    <HTMLContainer
      className="live-component"
      style={{ width: shape.props.w, height: shape.props.h }}
      onPointerDown={handled} onPointerUp={handled} onTouchStart={handled} onTouchEnd={handled}
      onKeyDown={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
    >
      <div className="live-component__head">
        <span title={file.name}>{file.name}</span>
        <LiveActions {...{ editing, run, active, play, done, code }}
          open={() => { opened.current = file; picker.current?.click() }}
          stop={() => session.stop(id, run)}
          interact={() => session.focus({ id, mode: 'view' })} />
      </div>
      <FileInput picker={picker} onPick={chosen => {
        if (!same_file(file, opened.current)) return report(stale)
        const pick = ++request.current
        void import_file(chosen, () => request.current === pick, next => {
          if (!current_file(editor, id, file)) return report(stale)
          code()
          save(next)
        }, report)
      }} />
      {issue && <p role="alert">{issue}</p>}
      <LiveBody {...{ editing, run, active, play, done, save, report, shape, session, file }} />
    </HTMLContainer>
  )
}

function file_change(current: TLGeoShape, file: Source, next: Source) {
  return {
    id: current.id, type: 'geo' as const, meta: { ...current.meta, live: next },
    ...(file.name === next.name ? {} : { props: { richText: toRichText(next.name) } }),
  }
}

function FileInput({ picker, onPick }: {
  picker: React.RefObject<HTMLInputElement>
  onPick(file: File): void
}) {
  return (
    <input type="file" accept=".tsx,.jsx,.js,.ts" hidden ref={picker}
      onChange={event => {
        const chosen = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (chosen) onPick(chosen)
      }} />
  )
}

async function import_file(
  file: File, active: () => boolean, save: (next: Source) => void, report: (s: string) => void,
) {
  if (file.size > live_source_bytes_max) return report(live_source_too_large)
  try {
    const next = read_source({ name: file.name, source: await file.text() })
    if (!active()) return
    if (!next) return report('Choose a TSX, JSX, TS or JS file with a shorter name.')
    save(next)
  } catch {
    if (active()) report('The file could not be read.')
  }
}

type Actions = {
  editing: boolean; run?: Run; active: boolean
  play(): void; done(): void; code(): void; open(): void; stop(): void; interact(): void
}

function LiveActions(a: Actions) {
  return (
    <div className="live-component__actions" data-live-control="">
      {!a.run && (
        <Button kind="icon" aria-label="Import file" onClick={a.open}>{icon_import}</Button>
      )}
      {!a.editing && <Button kind="quiet" onClick={a.code}>Code</Button>}
      {a.run ? (
        <Button kind="stop-edged" aria-label="Stop" onClick={a.stop}>{icon_stop}</Button>
      ) : (
        <Button kind="play-edged" aria-label="Play" onClick={a.play}>{icon_play}</Button>
      )}
      {a.active && <Button kind="quiet" onClick={a.done}>Done</Button>}
      {a.run && !a.active && <Button kind="action" onClick={a.interact}>Interact</Button>}
    </div>
  )
}

type Body = Props & Pick<Actions, 'editing' | 'run' | 'active' | 'play' | 'done'> & {
  save(next: Source, before: string): void
  report(message: string): void
}

function LiveBody(props: Body) {
  const { file, editing, play, done, run, report, save } = props
  const [still, keep] = useState<{ file: Source; png: string }>()
  if (editing) {
    return (
      <Suspense fallback={<p>Opening editor…</p>}>
        <LiveEditor source={file.source}
          change={(source, before) => save({ ...file, source }, before)}
          play={play} done={done} too_big={() => report(live_source_too_large)} />
      </Suspense>
    )
  }
  if (run && same_file(run.file, file)) {
    return <Preview key={run.generation} {...props} run={run} keep={keep}
      captured={still !== undefined && same_file(still.file, file)} />
  }
  if (still && same_file(still.file, file)) {
    return <img alt={file.name + ' still'} src={'data:image/png;base64,' + still.png}
      draggable={false} />
  }
  return <pre>{live_clip(file.source, live_source_shown_code_points_max)}</pre>
}

type View = Body & {
  run: Run
  captured: boolean
  keep(still: { file: Source; png: string }): void
}

function Preview({ run, active, session, shape, report, keep, captured }: View) {
  const { id } = shape
  const frame = useRef<HTMLIFrameElement>(null)
  const [event, show] = useState<string | null>(null)
  const enabled = active && event !== null
  useLayoutEffect(() => {
    if (!session.owns(id, run)) return
    return live_frame(frame.current!, run.file.source, msg => {
      if (!session.owns(id, run)) return
      if (msg.kind === 'error') {
        session.stop(id, run)
        report(msg.message)
      } else if (msg.kind === 'ready') show('')
      else if (msg.kind === 'still') keep({ file: run.file, png: msg.png })
      else if (session.state.get().focus?.id === id) show(msg.name + ' ' + String(msg.value))
    }, run.file.data)
  }, [session, id, run, report, keep])
  useLayoutEffect(() => {
    const node = frame.current!
    if (!enabled && document.activeElement === node) node.blur()
    node.inert = !enabled
  }, [enabled])
  return (
    <>
      <iframe ref={frame} sandbox="allow-scripts" title={run.file.name + ' preview'}
        data-still={captured || undefined}
        data-live-control={enabled ? '' : undefined} tabIndex={enabled ? 0 : -1} />
      {event !== '' && <p role="status">{event ?? 'Building…'}</p>}
    </>
  )
}
