// The board's home, opened from the board's name in the top strip: the board's own Home, over
// its canvas, under the top row. On the left, the board's name and what it is about, what waits
// on the person here, who is at work here, and its newest files; on the right, its pages in
// folders (page_folders_view.tsx), with New folder and New page beside their heading. On a
// phone, one column: the name, About, what waits, the pages, then who works and the files.
//
// Every line goes where it says. A page turns the canvas to it; an agent, or what it asks or
// answered, opens its chat on the page it worked on (agent_open.ts); a file goes to it on the
// board, and All files opens the board's files. Each puts the home away; so does the board's
// name pressed again, and Escape.

import './board_home.css'
import { useEffect, useMemo, useState } from 'react'
import { useValue, type Editor, type TLPageId, type TLShapeId } from 'tldraw'
import { assert } from '../shared/assert'
import { about_valid, about_words } from '../shared/board_about'
import type { AgentNow } from '../shared/board_agents_now'
import { ask_wants_yes, type Ask } from '../shared/board_asks'
import { folder_of, type FolderTree } from '../shared/page_folders'
import { pages_max } from '../shared/page_name'
import { lane_ask, page_turned_by_hand } from './agent_open'
import { chat_pin_clear } from './chat_pin'
import { board_home_close, board_home_set, use_board_home } from './board_home_open'
import { page_title, pages_listed, type PageListed } from './board_pages'
import { page_new } from './board_pages_view'
import { files_count, use_file_pages, type PageFiles } from './board_files'
import { Button } from './button'
import { use_features } from './features_data'
import { FileGlyph, FileIconAction, FileLineSaid, file_title } from './file_card'
import { follow_page_turned } from './follow_bindings'
import { asks_now, asks_with_unread, asks_yes, use_ticks } from './home_asks'
import { ago_words, use_latest } from './home_latest'
import { AgentLine, ask_unread, Waiting } from './home_lines'
import { agents_listed } from './home_summary'
import { icon_plus_page, icon_project_new, icon_row_opens } from './icons'
import { use_presence } from './motion'
import { page_front } from './page_front'
import {
  folder_create,
  folders_now,
  page_file,
  PagesTree,
  type PageMarks,
} from './page_folders_view'
import {
  page_visit_keep, page_visits_listed, page_visits_read, use_page_visits_revision,
  type PageVisit,
} from './page_visits'
import { place_go } from './place_go'
import { tally_none } from './rail_mark'

type Props = {
  editor: Editor
  session: string
  title: string

  // Opens the board's chat, as an agent is chosen; opens the board's files.
  onChat: () => void
  onFiles: () => void
}

export function BoardHome(props: Props) {
  const open = use_board_home(props.session)
  const presence = use_presence<HTMLDivElement>(open)
  const current = useValue('board home current page', () => props.editor.getCurrentPageId(), [
    props.editor,
  ])
  const current_title = useValue(
    'board home current page title',
    () => {
      const listed = pages_listed(props.editor.getPages(), null)
      const found = listed.find((one) => one.id === current)
      return found === undefined ? undefined : page_title(found)
    },
    [props.editor, current],
  )

  // Remember which page this device is on while the drawing is in front, not while home is open.
  useEffect(() => {
    if (!open) page_visit_keep(props.session, current, Date.now(), undefined, current_title)
  }, [open, props.session, current, current_title])

  // Leaving this board puts its home away; a board chosen from a list has opened its own.
  useEffect(() => () => board_home_close(props.session), [props.session])

  if (!presence.mounted) return null

  return (
    <div ref={presence.ref} className="board-home" {...presence.props}>
      <HomeOpen {...props} />
    </div>
  )
}

// What the home shows of the board from Home's own news: what waits here, and who works here.
function use_board_news(session: string) {
  const latest = use_latest()
  const flags = use_features()
  const { tick, ticked } = use_ticks()
  const own = asks_yes(latest?.asks ?? [], flags?.yes_thumbs === true).filter(
    (ask) => ask.board === session && (flags?.workflows === true || ask.workflow !== true),
  )
  const asks = asks_with_unread(ticked(own), latest?.entries ?? [], [{ id: session }])
  const waiting = asks_now(asks).check
  const agents = (latest?.agents ?? []).filter((agent) => agent.board === session)
  const board = latest?.boards.find((one) => one.id === session)
  const told = board as { told?: unknown } | undefined
  const about = about_valid(told?.told) ? about_words(told.told) : ''
  assert(waiting.every((ask) => ask.board === session), 'only this board’s asks wait here')
  return { waiting, agents, about, tick }
}

// What waits on each page, and whether an agent is there or works there.
function page_marks(waiting: readonly Ask[], agents: readonly AgentNow[]) {
  return (page: string): PageMarks => {
    const here = waiting.filter((ask) => ask.page === page)
    const marks = here.flatMap((ask): PageMarks['tally']['marks'][number][] =>
      ask.state === 'attention' || ask_wants_yes(ask)
        ? ['question']
        : ask_unread(ask)
          ? ['answer']
          : [],
    )
    const there = agents.filter((agent) => agent.page === page)
    return {
      tally: marks.length === 0 ? tally_none : { marks, more: false },
      working: there.some((agent) => agent.state === 'working'),
      listening: there.length > 0,
    }
  }
}

function HomeOpen({ editor, session, title, onChat, onFiles }: Props) {
  const { waiting, agents, about, tick } = use_board_news(session)
  const pages = useValue('board pages', () => editor.getPages(), [editor])
  const meta = useValue('board folders', () => editor.getDocumentSettings().meta, [editor])
  const current = useValue('page in front', () => editor.getCurrentPageId(), [editor])
  const editable = useValue('pages editable', () => !editor.getIsReadonly(), [editor])
  const listed = useMemo(() => pages_listed(pages, null), [pages])
  // The folders are read again whenever the pages or the document change.
  const tree = useMemo(() => folders_now(editor, listed), [editor, listed, meta])
  const [naming, naming_set] = useState(false)
  const now_ms = Date.now()
  const go = use_goes(editor, session, onChat)
  const working = agents_listed(agents.filter((agent) => agent.state !== 'idle'), now_ms)
  const revision = use_page_visits_revision()
  const visits = useMemo(
    () => page_visits_listed(page_visits_read(session), listed),
    [session, listed, revision],
  )
  const where = (page: string | null) => page_named(listed, page) ?? title
  useEffect(() => {
    const escape = (event: KeyboardEvent) => event.key === 'Escape' && board_home_set(null)
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [])
  return (
    <div className="board-home__body">
      <h2 className="board-home__title">{title}</h2>
      {about !== '' && <p className="board-home__about">{about}</p>}
      <LastVisited
        visits={visits} listed={listed} tree={tree} current={current}
        agents={agents} now_ms={now_ms} onTurn={go.page}
      />
      <div className="board-home__waiting">
        <Waiting
          waiting={waiting} named={(ask) => where(ask.page)} now_ms={now_ms}
          onAsk={(ask) => go.chat(ask.chat ?? ask.who, ask.page)}
          onCheck={tick}
          hideEmpty
        />
      </div>
      <section className="board-home__pages" aria-label="Pages">
        <PagesHead
          editable={editable}
          full={listed.length >= pages_max}
          onFolder={() => naming_set(true)}
          onPage={() => go.page_new(listed, tree, null)}
        />
        <PagesTree
          editor={editor} tree={tree} listed={listed}
          current={current} editable={editable}
          marks={page_marks(waiting, agents)}
          opening={opening(tree, current, working)}
          naming={naming}
          onNamed={(name) => {
            naming_set(false)
            if (name !== null) folder_create(editor, name)
          }}
          onTurn={go.page}
          onNewPage={(folder) => go.page_new(listed, tree, folder)}
        />
      </section>
      <AtWork
        working={working} where={where} now_ms={now_ms}
        onAgent={(agent) => go.chat(agent.name, agent.page)}
      />
      <HomeFiles editor={editor} session={session} onFiles={onFiles} onGo={go.file} />
    </div>
  )
}

const page_named = (listed: readonly PageListed[], page: string | null) => {
  const found = listed.find((one) => one.id === page)
  return found === undefined ? null : page_title(found)
}

// The folders open as the home opens: the one the page in front is in, and each that an agent
// at work belongs to.
function opening(tree: FolderTree, current: string, working: readonly AgentNow[]): string[] {
  const pages = [current, ...working.flatMap((agent) => (agent.page === null ? [] : [agent.page]))]
  const folders = pages.flatMap((page) => {
    const listed = tree.folders.some((one) => one.pages.includes(page))
    return listed ? [folder_of(tree, page)!] : []
  })
  return [...new Set(folders)]
}

// Where each line of the home goes, each putting the home away.
function use_goes(editor: Editor, session: string, onChat: () => void) {
  const away = () => board_home_set(null)
  const turn = (page: string | null) => {
    if (page === null || editor.getPage(page as TLPageId) === undefined) return false

    if (page !== editor.getCurrentPageId()) page_front(editor, page as TLPageId)

    follow_page_turned(session, editor)
    return true
  }
  return {
    page: (page: string) => {
      if (turn(page)) page_turned_by_hand(session, page)
      away()
    },
    chat: (lane: string | null, _page: string | null) => {
      chat_pin_clear()

      if (lane !== null) lane_ask(session, lane)

      onChat()
      away()
    },
    page_new: (listed: readonly PageListed[], tree: FolderTree, folder: string | null) => {
      if (listed.length >= pages_max || editor.getIsReadonly()) return

      const made = page_new(editor, listed)
      page_file(editor, tree, made, folder)
      follow_page_turned(session, editor)
      away()
    },
    file: (id: TLShapeId) => {
      away()
      place_go(editor, { ids: [id] })
      follow_page_turned(session, editor)
    },
  }
}

type HeadProps = {
  editable: boolean
  full: boolean
  onFolder: () => void
  onPage: () => void
}

function PagesHead({ editable, full, onFolder, onPage }: HeadProps) {
  return (
    <div className="board-home__pages-head">
      <h3 className="board-home__heading">Pages</h3>
      {editable && (
        <>
          <Button kind="disc" aria-label="New folder" title="New folder" onClick={onFolder}>
            {icon_project_new}
          </Button>
          <Button
            kind="disc"
            aria-label="New page"
            title={full ? `A board holds ${pages_max}` : 'New page'}
            disabled={full}
            onClick={onPage}
          >
            {icon_plus_page}
          </Button>
        </>
      )}
    </div>
  )
}

type WorkProps = {
  working: readonly AgentNow[]
  where: (page: string | null) => string
  now_ms: number
  onAgent: (agent: AgentNow) => void
}

type RecentProps = {
  visits: readonly PageVisit[]
  listed: readonly PageListed[]
  tree: FolderTree
  current: string
  agents: readonly AgentNow[]
  now_ms: number
  onTurn: (page: string) => void
}

function LastVisited({ visits, listed, tree, current, agents, now_ms, onTurn }: RecentProps) {
  if (visits.length === 0) return null

  const folder_name = (page: string): string | null => {
    const id = folder_of(tree, page)
    return id === null ? null : (tree.folders.find((one) => one.id === id)?.name ?? null)
  }

  return (
    <section className="lines__part board-home__recent" aria-label="Last visited">
      <h3 className="lines__head">Last visited</h3>
      <ul className="lines__list board-home__lines">
        {visits.map((visit) => {
          const name = page_named(listed, visit.id)
          if (name === null) return null

          const folder = folder_name(visit.id)
          const here = visit.id === current
          const has_agent = agents.some((agent) => agent.page === visit.id)
          return (
            <li key={visit.id}>
              <Button
                kind="row"
                className="board-home__recent-row"
                aria-current={here ? 'page' : undefined}
                onClick={() => onTurn(visit.id)}
              >
                <span className="board-home__recent-slot" aria-hidden="true">
                  {has_agent && <span className="board-home__recent-dot" />}
                </span>
                <span className="board-home__recent-name">{name}</span>
                <span className="board-home__recent-meta">
                  {folder !== null && <span className="board-home__recent-folder">{folder}</span>}
                  <span className="board-home__recent-when">{ago_words(visit.at_ms, now_ms)}</span>
                </span>
              </Button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function AtWork({ working, where, now_ms, onAgent }: WorkProps) {
  if (working.length === 0) return null

  return (
    <section className="lines__part board-home__work" aria-label="At work">
      <h3 className="lines__head">At work</h3>
      <ul className="lines__lanes board-home__lines">
        {working.map((agent) => (
          <AgentLine
            key={agent.id}
            agent={agent}
            where={where(agent.page)}
            now_ms={now_ms}
            onAgent={onAgent}
          />
        ))}
      </ul>
    </section>
  )
}

// How many of the board's files the home shows; All files opens the rest.
const files_shown_max = 2

// The newest files: those of the newest pages, the last laid down first.
function files_newest(pages: readonly PageFiles[]) {
  const newest = [...pages].reverse().flatMap(({ files }) => [...files].reverse())
  return newest.slice(0, files_shown_max)
}

type FilesProps = {
  editor: Editor
  session: string
  onFiles: () => void
  onGo: (id: TLShapeId) => void
}

function HomeFiles({ editor, session, onFiles, onGo }: FilesProps) {
  const flags = use_features()
  const pages = use_file_pages(editor, flags?.files === true ? session : null)
  const count = files_count(pages)

  if (flags?.files !== true || count === 0) return null

  return (
    <section className="lines__part board-home__files" aria-label="Files">
      <h3 className="lines__head">Files</h3>
      <ul className="lines__list board-home__lines">
        {files_newest(pages).map(({ id, file }) => (
          <li key={id} className="file-line">
            <Button
              kind="row"
              className="board-home__file"
              aria-label={'Show on the board: ' + file_title(file)}
              onClick={() => onGo(id)}
            >
              <FileGlyph type={file.type} small />
              <span className="file-line__words">
                <span className="file-line__name">{file_title(file)}</span>
                <FileLineSaid file={file} />
              </span>
            </Button>
            <FileIconAction file={file} />
          </li>
        ))}
      </ul>
      {count > 0 && (
        <span className="board-home__all">
          <Button kind="action" onClick={onFiles}>
            {count === 1 ? '1 file' : `All ${count} files`} {icon_row_opens}
          </Button>
        </span>
      )}
    </section>
  )
}
