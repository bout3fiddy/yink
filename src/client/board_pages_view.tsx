import {
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import {
  PageRecordType,
  getIndexAbove,
  useValue,
  type Editor,
  type TLPageId,
  type TLShapeId,
} from 'tldraw'
import { assert } from '../shared/assert'
import {
  page_beside,
  page_day,
  page_key,
  page_opening,
  page_title,
  pages_listed,
  type PageListed,
} from './board_pages'
import { page_name_clean, page_name_length_max, pages_max } from '../shared/page_name'
import { pen_page } from './first_page'
import { board_loading } from './board_loading'
import { ConfirmDelete } from './confirm_delete'
import { icon_pages, icon_plus_page, icon_rename_small } from './icons'
import { PictureReads } from './picture_reads'
import { picture_fetch } from './page_shots'
import { page_thumbs_for } from './page_thumbs'
import { use_second } from './press_hold'
import { page_front } from './page_front'
import { Grow, use_presence, use_turn } from './motion'
import { TitleSlotContext } from './title_slot'
import { use_media } from './use_media'
import { Button } from './button'
import { FilesByPage, files_count, use_file_pages } from './board_files'
import { use_features } from './features_data'
import { place_go } from './place_go'
import { use_name_finish } from './name_finish'
import { TalkBoard } from './talk_board'

type Store = Pick<Storage, 'getItem' | 'setItem'>

const narrow_query = '(max-width: 720px)'

export function page_opening_install(
  editor: Editor,
  session: string,
  started_ms: number | null,
  storage: () => Store | null = () => window.localStorage,
): () => void {
  const listed = pages_listed(editor.getPages(), started_ms)
  const front = pen_page(editor.store, session, storage)
  const opening = page_opening(listed, front) as TLPageId

  if (opening !== editor.getCurrentPageId()) editor.setCurrentPage(opening)

  const stop_beside = page_beside_install(editor)

  let held = editor.getCurrentPageId() as string
  const stop_kept = editor.store.listen(
    () => {
      const now = editor.getCurrentPageId()

      if (now === held) return

      held = now

      try {
        storage()?.setItem(page_key(session), now)
      } catch {
      }
    },
    { scope: 'session' },
  )
  return () => {
    stop_kept()
    stop_beside()
  }
}

function page_beside_install(editor: Editor): () => void {
  let beside: { removed: TLPageId; to: TLPageId } | null = null
  const before = editor.sideEffects.registerBeforeDeleteHandler('page', (page) => {
    if (page.id !== editor.getCurrentPageId()) return

    const to = page_beside(pages_listed(editor.getPages(), null), page.id) as TLPageId | null
    beside = to === null ? null : { removed: page.id, to }
  })
  const after = editor.sideEffects.registerAfterDeleteHandler('page', (page) => {
    if (beside?.removed !== page.id) return

    const { to } = beside
    beside = null
    if (editor.getPage(to) !== undefined) page_front(editor, to)
  })
  return () => {
    before()
    after()
  }
}

type Props = {
  editor: Editor
  session: string
  title: string
  started_ms: number | null

  onTurn?: () => void

  stone?: boolean
  asked?: boolean
  onAsked?: () => void
}

export function BoardPages(props: Props) {
  const { editor, session, title, started_ms, onTurn, stone: stands = true } = props
  const slot = useContext(TitleSlotContext)
  const [open, open_set] = useState(false)
  const [first_view, first_view_set] = useState<'pages' | 'files'>('pages')
  const loading = board_loading(editor.store)
  const { asked, onAsked } = props
  useEffect(() => {
    if (!asked) return

    first_view_set('files')
    loading?.finish()
    open_set(true)
    onAsked?.()
  }, [asked, onAsked, loading])
  const ready = useValue('pages ready', () => loading?.whole.get() ?? true, [loading])
  const phase = !open ? 'closed' : ready ? 'listed' : 'waiting'
  const show = () => {
    loading?.finish()
    first_view_set('pages')
    open_set(true)
  }
  const pill = useRef<HTMLButtonElement>(null)
  const presence = use_presence<HTMLDivElement>(phase === 'listed', undefined, true)
  const pages = useValue('board pages', () => editor.getPages(), [editor])
  const current = useValue('page in front', () => editor.getCurrentPageId(), [editor])
  const listed = useMemo(() => pages_listed(pages, started_ms), [pages, started_ms])
  const here = listed.find((page) => page.id === current) ?? listed.at(-1)!
  const many = listed.length > 1
  const dialog = useId()
  const close = (back = true) => {
    open_set(false)

    if (back) window.requestAnimationFrame(() => pill.current?.focus({ preventScroll: true }))
  }

  const stone = (
    <PagesStone
      pill={pill}
      open={open}
      dialog={dialog}
      said={pill_said(here, listed.length)}
      number={many ? here.number : null}
      onPress={() => (open ? close() : show())}
    />
  )

  return (
    <>
      {stands && slot !== null && createPortal(stone, slot)}
      {presence.mounted && (
        <PagesOpen
          id={dialog}
          editor={editor}
          session={session}
          title={title}
          listed={listed}
          current={current}
          close={close}
          onTurn={onTurn}
          presence={presence}
          first_view={first_view}
        />
      )}
    </>
  )
}

type StoneProps = {
  pill: RefObject<HTMLButtonElement>
  open: boolean
  dialog: string
  said: string
  number: number | null
  onPress: () => void
}

function PagesStone({ pill, open, dialog, said, number, onPress }: StoneProps) {
  return (
    <div className="pages-pill" data-open={open}>
      <button
        ref={pill}
        type="button"
        className="pages-pill__button"
        aria-label={said}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialog : undefined}
        title="Pages"
        onClick={onPress}
      >
        {icon_pages}
        {number !== null && <span className="pages-pill__number">{number}</span>}
      </button>
    </div>
  )
}

type OpenProps = {
  id: string
  editor: Editor
  session: string
  title: string
  listed: readonly PageListed[]
  current: string
  close: (back?: boolean) => void
  onTurn?: () => void

  presence: { ref: RefObject<HTMLDivElement>; props: object }
  first_view: 'pages' | 'files'
}

function PagesOpen(props: OpenProps) {
  const { id, editor, session, title, listed, current, close, onTurn, presence } = props
  const whole = use_media(narrow_query)
  const first = useRef<HTMLButtonElement>(null)
  const newest_first = [...listed].reverse()

  const now_ms = useMemo(() => Date.now(), [])
  const { days, days_shown } = days_said(newest_first, now_ms, whole)
  const [doomed, doomed_set] = useState<PageListed | null>(null)
  useEffect(() => {
    first.current?.focus({ preventScroll: true })
  }, [])

  const { editable, full, go } = use_page_go(editor, listed, close, onTurn)
  const count = `${listed.length} ${listed.length === 1 ? 'page' : 'pages'}`
  const files = use_files_view(editor, listed, close, onTurn, props.first_view)
  const grid = files.shown === null
  const { shots, items, thumbs, reads } = use_shots(editor, session, newest_first, grid)
  const turned = use_turn<HTMLDivElement>(grid)

  return createPortal(
    <div ref={presence.ref} className="pages" data-whole={whole}
      onKeyDown={escape_closes(close)} {...presence.props}>
      {!whole && <div className="pages__scrim" onPointerDown={() => close(false)} />}
      <div className="pages__box" id={id} role="dialog" aria-modal="true" aria-label="Pages">
        <PagesHead whole={whole} title={title} count={count} first={first} close={close}>
          {files.tabs(count)}
        </PagesHead>
        <Grow className="pages__grow">
          <div ref={turned} className="pages__view">
            {files.shown}
            <div className="pages__scroll" hidden={!grid}>
              <ul ref={items} className="pages__items" role="list">
                {editable && (
                  <li>
                    <PageNew full={full} turn={() => go()} />
                  </li>
                )}
                {newest_first.map((page, n) => (
                  <li key={page.id} data-page={page.id}>
                    <PageItem
                      page={page}
                      day={days[n]!}
                      day_shown={days_shown[n]!}
                      here={page.id === current}
                      reads={reads}
                      shot={shots.get(page.id)}
                      missing={(url) => thumbs.missing(page.id, url)}
                      whole={whole}
                      press={() => (page.id === current ? close() : go(page.id))}
                      rename={editable ? (name) => page_rename(editor, page, name) : null}
                      doom={editable && listed.length > 1 ? () => doomed_set(page) : null}
                    />
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Grow>
      </div>
      {doomed && <PageDeleting editor={editor} page={doomed} back={first} done={doomed_set} />}
    </div>,
    document.body,
  )
}

function use_page_go(
  editor: Editor,
  listed: readonly PageListed[],
  close: () => void,
  onTurn?: () => void,
) {
  const editable = useValue('pages editable', () => !editor.getIsReadonly(), [editor])
  const full = listed.length >= pages_max
  const go = (page?: string) => {
    if (page) page_front(editor, page as TLPageId)
    else if (!full && editable) page_new(editor, listed)
    else return
    onTurn?.()
    close()
  }
  return { editable, full, go }
}

const escape_closes = (close: () => void) => (event: KeyboardEvent) => {
  if (event.key !== 'Escape') return

  event.stopPropagation()
  close()
}

function days_said(newest_first: readonly PageListed[], now_ms: number, whole: boolean) {
  const days = newest_first.map((page) => page_day(page.started_ms, now_ms, whole))
  let said: string | null = null
  const days_shown = newest_first.map((page, n) => {
    const shown = (whole || page.name === null) && days[n] !== said
    said = shown ? days[n]! : said
    return shown
  })
  assert(days_shown.length === days.length, 'each page is dated or not')
  return { days, days_shown }
}

type HeadProps = {
  whole: boolean
  title: string
  count: string
  first: RefObject<HTMLButtonElement>
  close: (back?: boolean) => void

  children: ReactNode
}

function PagesHead({ whole, title, count, first, close, children }: HeadProps) {
  const closer = (
    <Button
      kind="close"
      ref={first}
      className="pages__close"
      aria-label="Close pages"
      onClick={() => close()}
    />
  )

  if (!whole) {
    return (
      <div className="pages__head">
        {children ?? <span className="pages__count">{count}</span>}
        {closer}
      </div>
    )
  }

  return (
    <div className="pages__head">
      <span className="pages__stone">{closer}</span>
      <span className="pages__title">
        <span className="pages__name">{title}</span>
        {children ?? <span className="pages__count">{count}</span>}
      </span>
    </div>
  )
}

function use_files_view(
  editor: Editor,
  listed: readonly PageListed[],
  close: (back?: boolean) => void,
  onTurn: (() => void) | undefined,
  first_view: 'pages' | 'files',
) {
  const board = useContext(TalkBoard)
  const flags = use_features()
  const pages = use_file_pages(editor, flags?.files === true ? (board?.session ?? null) : null)
  const [view, view_set] = useState<'pages' | 'files'>(first_view)
  const named = (id: string) => {
    const page = listed.find((one) => one.id === id)
    return page === undefined ? '' : page_title(page)
  }
  const go = (id: TLShapeId) => {
    close(false)
    place_go(editor, { ids: [id] })
    onTurn?.()
  }
  const select = (tab: HTMLButtonElement, next: typeof view) => {
    tab.focus({ preventScroll: true })
    view_set(next)
  }
  const n = files_count(pages)
  const tabs = (count: string) =>
    flags?.files !== true || board === null ? null : (
      <span className="pages__switch" role="tablist" aria-label="Pages or files">
        <Button
          kind="quiet"
          role="tab"
          className="pages__switch-tab"
          aria-selected={view === 'pages'}
          onClick={(event) => select(event.currentTarget, 'pages')}
        >
          {count}
        </Button>
        <Button
          kind="quiet"
          role="tab"
          className="pages__switch-tab"
          aria-selected={view === 'files'}
          onClick={(event) => select(event.currentTarget, 'files')}
        >
          {n} {n === 1 ? 'file' : 'files'}
        </Button>
      </span>
    )
  const shown =
    view === 'files' ? (
      <div className="pages__scroll">
        <FilesByPage pages={pages} named={named} go={go} />
      </div>
    ) : null
  return { tabs, shown }
}

function PageNew({ full, turn }: { full: boolean; turn: () => void }) {
  return (
    <button type="button" className="pages__item pages__item--new" disabled={full} onClick={turn}>
      <span className="pages__shot">{icon_plus_page}</span>
      <span className="pages__words">
        <span className="pages__lead">New page</span>
        {full && <span className="pages__more">A board holds {pages_max}</span>}
      </span>
    </button>
  )
}

type ItemProps = {
  page: PageListed
  day: string | null
  day_shown: boolean
  here: boolean
  shot: string | null | undefined
  missing: (url: string) => void
  reads: PictureReads<Blob> | null
  whole: boolean
  press: () => void

  rename: ((name: string | null) => void) | null

  doom: (() => void) | null
}

type PictureProps = Pick<ItemProps, 'shot' | 'missing'> & { reads: PictureReads<Blob> }

function PagePicture({ shot, missing, reads }: PictureProps) {
  const [file, set_file] = useState<{ path: string; url: string } | null>(null)
  const local = shot?.startsWith('blob:')
  const shown = local ? shot : file?.path === shot ? file?.url : null
  useEffect(() => {
    if (!shot || local) return
    let gone = false
    let kept: string | null = null
    void reads.read(shot).then((blob) => {
      if (gone) return
      if (!blob) return missing(shot)
      kept = URL.createObjectURL(blob)
      set_file({ path: shot, url: kept })
    })
    return () => {
      gone = true
      if (kept) URL.revokeObjectURL(kept)
    }
  }, [shot, reads, local])
  return (
    <span className="pages__shot">
      {shown && <img src={shown} alt="" draggable={false} onError={() => missing(shot!)} />}
    </span>
  )
}

function PageItem(props: ItemProps) {
  const { page, day, day_shown, here, whole, press, rename, doom } = props
  const [naming, naming_set] = useState(false)
  const words = useRef<HTMLButtonElement>(null)
  const title = page_title(page)
  const held = use_second(`Hold to delete ${title}`, doom ?? undefined)
  const numbered = page.name === null ? null : `page ${page.number}`
  const said = [title, numbered, day, here ? 'you are here' : null].filter(Boolean).join(', ')
  const picture = props.reads && <PagePicture {...props} reads={props.reads} />

  if (!here || rename === null) {
    return (
      <button
        type="button"
        className="pages__item"
        data-here={here}
        aria-current={here ? 'page' : undefined}
        aria-label={said}
        {...held.props}
        onClick={(event) => held.tapped(event) && press()}
      >
        {picture}
        <PageWords page={page} day={day} day_shown={day_shown} here={here} whole={whole} />
      </button>
    )
  }

  const named = () => {
    naming_set(false)
    window.requestAnimationFrame(() => words.current?.focus({ preventScroll: true }))
  }

  return (
    <div className="pages__item" data-here="true">
      <button
        type="button"
        className="pages__front"
        aria-current="page"
        aria-label={said}
        {...held.props}
        onClick={(event) => held.tapped(event) && press()}
      >
        {picture}
      </button>
      {naming ? (
        <PageNaming
          {...{ page, day, day_shown, whole }}
          done={(name) => {
            rename(name)
            named()
          }}
          cancel={named}
        />
      ) : (
        <button
          ref={words}
          type="button"
          className="pages__rename"
          aria-label={page.name === null ? `Name ${title}` : `Rename ${title}`}
          {...held.props}
          onClick={(event) => held.tapped(event) && naming_set(true)}
        >
          <PageWords page={page} day={day} day_shown={day_shown} here whole={whole} pencil />
        </button>
      )}
    </div>
  )
}

type WordsProps = {
  page: PageListed
  day: string | null
  day_shown: boolean
  here: boolean
  whole: boolean
  pencil?: boolean

  field?: ReactNode
}

function PageWords(props: WordsProps) {
  const { page, day, day_shown, here, whole, pencil: named, field } = props
  const pencil = named === true && <span className="pages__pencil">{icon_rename_small}</span>

  if (!whole) {
    return (
      <span className="pages__words">
        <span className="pages__number">{page.number}</span>
        {field}
        {!field && page.name !== null && <span className="pages__called">{page.name}</span>}
        {!field && page.name === null && day_shown && day !== null && (
          <span className="pages__day">{day}</span>
        )}
        {pencil}
      </span>
    )
  }

  const numbered = page.name === null ? null : `Page ${page.number}`
  const below = [numbered, day_shown ? day : null, here ? 'you are here' : null]
    .filter(Boolean)
    .join(', ')
  return (
    <span className="pages__words">
      <span className="pages__lead">
        {field ?? <span className="pages__title-text">{page_title(page)}</span>}
        {pencil}
      </span>
      {below !== '' && (
        <span className="pages__more">{below.charAt(0).toUpperCase() + below.slice(1)}</span>
      )}
    </span>
  )
}

type NamingProps = Pick<WordsProps, 'page' | 'day' | 'day_shown' | 'whole'> & {
  done: (name: string | null) => void
  cancel: () => void
}

function PageNaming({ done, cancel, ...words }: NamingProps) {
  const { page, whole } = words
  const [draft, draft_set] = useState(page.name ?? '')
  const finish = use_name_finish((keep) => {
    if (keep) done(page_name_clean(draft))
    else cancel()
  }, 'keep')

  const field = (
    <input
      className="pages__input"
      aria-label={`Name of page ${page.number}`}
      value={draft}
      maxLength={page_name_length_max}
      autoFocus
      enterKeyHint="done"
      placeholder={whole ? `Page ${page.number}` : 'Name'}
      onChange={(event) => draft_set(event.target.value)}
      onFocus={(event) => event.target.select()}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return

        event.stopPropagation()
        finish(false)
      }}
    />
  )
  return (
    <form
      className="pages__naming"
      onSubmit={(event) => {
        event.preventDefault()
        finish(true)
      }}
    >
      <PageWords {...words} here field={field} />
    </form>
  )
}

function use_shots(editor: Editor, session: string, listed: readonly PageListed[], grid: boolean) {
  const items = useRef<HTMLUListElement>(null)
  const reads = useMemo(() => grid ? new PictureReads(picture_fetch) : null, [editor, grid])
  useEffect(() => reads?.mount(), [reads])
  const thumbs = useMemo(() => page_thumbs_for(editor, session), [editor, session])
  const shots = useValue('page shots', () => thumbs.shots.get(), [thumbs])
  const order = listed.map((page) => page.id)
  const order_key = order.join(' ')
  useEffect(() => {
    if (!grid) return
    const close = thumbs.open(order)
    const seen = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const page = (target as HTMLElement).dataset.page

        if (page !== undefined) thumbs.view(page, isIntersecting)
      }
    })

    for (const item of items.current?.querySelectorAll<HTMLElement>('[data-page]') ?? []) {
      seen.observe(item)
    }

    return () => {
      seen.disconnect()
      close()
    }
  }, [thumbs, order_key, grid])
  return { shots, items, thumbs, reads }
}

function pill_said(here: PageListed, count: number): string {
  if (count < 2) return 'Pages'

  const named = here.name === null ? '' : `, ${here.name}`
  return `Pages, page ${here.number} of ${count}${named}`
}

export function page_rename(editor: Editor, page: PageListed, name: string | null) {
  if (name === page.name) return

  const kept = name ?? `Page ${page.number}`
  if (editor.getPage(page.id as TLPageId) === undefined) return
  editor.run(() => editor.updatePage({ id: page.id as TLPageId, name: kept }), {
    history: 'ignore',
  })
}

type DeletingProps = {
  editor: Editor
  page: PageListed

  back: RefObject<HTMLButtonElement>
  done: (page: null) => void
}

export function PageDeleting({ editor, page, back, done }: DeletingProps) {
  return (
    <ConfirmDelete
      {...page_delete_said(page)}
      action="Delete page"
      onCancel={() => done(null)}
      onConfirm={() => {
        done(null)
        page_delete(editor, page.id as TLPageId)
        window.requestAnimationFrame(() => back.current?.focus({ preventScroll: true }))
      }}
    />
  )
}

export function page_delete_said(page: PageListed): { title: string; said: string } {
  if (page.name === null) {
    return {
      title: `Delete page ${page.number}?`,
      said: 'Its drawing goes from every screen. Undo here brings it back.',
    }
  }

  return {
    title: `Delete “${page.name}”?`,
    said: `Page ${page.number} and its drawing go from every screen. Undo here brings it back.`,
  }
}

export function page_delete(editor: Editor, page: TLPageId) {
  const listed = pages_listed(editor.getPages(), null)
  const beside = page_beside(listed, page) as TLPageId | null

  if (beside === null || editor.getIsReadonly()) return

  editor.markHistoryStoppingPoint('page delete')

  if (editor.getCurrentPageId() === page) page_front(editor, beside)

  editor.deletePage(page)
  assert(editor.getPage(page) === undefined, 'a deleted page is gone')
  assert(editor.getCurrentPageId() !== page, 'a deleted page is not in front')
}

export function page_new(editor: Editor, listed: readonly PageListed[]): TLPageId {
  const top = editor.getPages().reduce((a, b) => (a.index > b.index ? a : b))
  const id = PageRecordType.createId()
  editor.run(
    () => {
      editor.createPage({
        id,
        name: `Page ${listed.length + 1}`,
        index: getIndexAbove(top.index),
        meta: { started_ms: Date.now() },
      })
    },
    { history: 'ignore' },
  )
  assert(editor.getPage(id) !== undefined, 'a new page is made')
  editor.setCurrentPage(id)
  return id
}
