// The board's pages with their pictures. On the Mac a pill beside the board's name opens them;
// a pen has no pill: its pages are on the board's home (board_home.tsx), whose Files opens this
// box on its files. The pill says which page is in front; on a board of one page it is the page
// icon alone. Pressed, it opens every page of the board: on an iPad in a box in the middle of
// the board, as a grid of pictures, and on a phone over the whole screen, as a list. "New page"
// comes first, then the newest page, down to the first. A page chosen comes to the front on this
// device only.
//
// A page may be named, and its name is the board's: every screen, and every agent, sees it.
// The page in front is renamed by pressing its name; an agent names the pages it makes.
//
// A page is deleted by holding it, as a board in the list is, and the board asks first. It goes
// from every screen, and Undo here brings it back. A screen that had it in front turns to the
// page before it. The last page of a board is kept.
//
// The pill stands in the title's slot, where a drawing's views stand too, and never over what
// is drawn. The Pencil cannot draw through the box: a press outside it puts it away.
//
// On a canvas that cannot be drawn on, the Mac's, the pages are only turned: none is made or
// named there.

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

// A board opens on the page this device was last on, or on its newest page. Installed before
// the kept camera, which belongs to that page.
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

  // Kept as the page in front changes, by a press here or because it went from under us.
  let held = editor.getCurrentPageId() as string
  const stop_kept = editor.store.listen(
    () => {
      const now = editor.getCurrentPageId()

      if (now === held) return

      held = now

      try {
        storage()?.setItem(page_key(session), now)
      } catch {
        // A full or closed store keeps nothing: the board opens next on its newest page.
      }
    },
    { scope: 'session' },
  )
  return () => {
    stop_kept()
    stop_beside()
  }
}

// A page deleted under this device, by another screen, by Undo or by Redo, while it is in
// front: this device turns to the page before it, as the screen that deleted it did. tldraw
// alone would turn to the first page.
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

  // Told when a page is chosen here by hand, after it has come to the front.
  onTurn?: () => void

  // Whether the stone stands in the title's slot: on the pen, the board's home opens the box
  // instead, on its files (board_home.tsx). Asked for, it opens on them, and says it has.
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
  // Page turns, deletion and thumbnails all need the complete page, including its groups.
  const ready = useValue('pages ready', () => loading?.whole.get() ?? true, [loading])
  const phase = !open ? 'closed' : ready ? 'listed' : 'waiting'
  const show = () => {
    loading?.finish()
    first_view_set('pages')
    open_set(true)
  }
  const pill = useRef<HTMLButtonElement>(null)
  // Put away, the box goes as it came, and only then leaves the page.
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

// The stone in the title's slot that opens the pages, saying which page is in front.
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

  // What keeps it on the page while it goes. Inside the portal, where its motion is.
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
  // Turned between its pages and its files, the box glides to its new height, and what it
  // shows rises in.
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

// A page chosen comes to the front, or a new one is made, and the pages are put away.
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

// Escape puts the pages away, and goes no further.
const escape_closes = (close: () => void) => (event: KeyboardEvent) => {
  if (event.key !== 'Escape') return

  event.stopPropagation()
  close()
}

// A day is said once, on the newest page of it that says days, as the chat says it once over
// its messages. In the grid a named page says its name instead.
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

  // The count as a switch between the pages and the files, where the board shows files.
  children: ReactNode
}

// On a phone the close is a stone at the top left, as a whole-screen view has, beside the
// board's name. In the box it is at the top right, across from the count.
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

// The board's files beside its pages: the count becomes two tabs, its pages and its files, and
// the files' tab shows them by page in the pages' place. Pressing a file goes to it.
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
  // WebKit can leave the keyboard outside the dialog on a click. Keep
  // Escape and the next Tab on the panel the person just chose.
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

  // Null where pages are not named.
  rename: ((name: string | null) => void) | null

  // Asks to delete the page, once it is held; null where it cannot be deleted.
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

// A page, its picture and what it is called. The page in front has its picture and its name
// apart: the picture puts the pages away, and the name, pressed, is typed over.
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

  // The field its name is typed in, in the name's own place.
  field?: ReactNode
}

// In the grid, the page's number and its name, or the day it was started. In the list, its
// name over its number, day and whether it is in front. A page that can be named shows a
// pencil while it is in front. Named, only its name turns into the field: the rest stands.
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

// The name typed where it stands. Return or leaving the field keeps it, and so does putting
// the pages away; Escape keeps the name it had. A name left empty is the page's number again.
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

// The pictures of the pages, drawn while the list is open and kept while the board is: those in
// view first, then the rest in the list's order.
// The grid stays mounted behind Files to keep its place. Only a visible
// grid owns reads, observers and exports. Each return gets a fresh queue.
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
    // The order is read again only when it changes, not as each render makes a new list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thumbs, order_key, grid])
  return { shots, items, thumbs, reads }
}

// What the pill says to a screen reader: the page in front, by its number and its name.
function pill_said(here: PageListed, count: number): string {
  if (count < 2) return 'Pages'

  const named = here.name === null ? '' : `, ${here.name}`
  return `Pages, page ${here.number} of ${count}${named}`
}

// A name for every screen. Named nothing, the page is called by its number again. Naming is not
// a change to the drawing that Undo takes back.
export function page_rename(editor: Editor, page: PageListed, name: string | null) {
  if (name === page.name) return

  const kept = name ?? `Page ${page.number}`
  assert(editor.getPage(page.id as TLPageId) !== undefined, 'a page named is a page of the board')
  editor.run(() => editor.updatePage({ id: page.id as TLPageId, name: kept }), {
    history: 'ignore',
  })
}

type DeletingProps = {
  editor: Editor
  page: PageListed

  // Where the focus goes once the page is deleted, and the asking put away.
  back: RefObject<HTMLButtonElement>
  done: (page: null) => void
}

// The board asks before the page held is deleted.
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

// What the board asks before a page is deleted.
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

// The page and its drawing go, on every screen, as one step that Undo takes back. Deleted while
// in front here, the page before it comes to the front first.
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

// A blank page on top of the others, started today, and in front here. Turning the page is not
// a change to the drawing that Undo takes back.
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
