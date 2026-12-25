// A board's pages in folders, on the board's home: each folder drawn as a project is in the list
// of boards, and each page as a board is there (shared/page_folders.ts). A folder's caret, or its
// name, folds its pages away; folded, it says how many it holds and tallies what waits on them;
// open, its plus makes a new page in it. A page's row turns the canvas to it; the page in front
// is on pale moss, an agent there is a dot before its name, and what waits there is its tally.
//
// The gestures are the list of boards' own (rail_drag.ts): a page or a folder held lifts, and
// slid, latches from place to place, a page into a folder by going over its name; held and let
// go without moving, it brings its menu, Rename and Delete. Deleting a folder deletes no page:
// its pages go to the top, where the pages in no folder stand, under no heading.

import { useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { Editor, JsonObject, TLPageId } from 'tldraw'
import { assert } from '../shared/assert'
import type { Filing } from '../shared/board_project'
import { page_name_clean } from '../shared/page_name'
import {
  document_meta_with,
  filings_changed,
  folder_added,
  folder_removed,
  folder_renamed,
  folder_unfiled,
  folders_read,
  folders_tree,
  page_meta_filed,
  type FolderTree,
  type PageFiling,
  type PageFolder,
} from '../shared/page_folders'
import { menu_keys, use_menu_focus, use_menu_outside } from './board_actions'
import { page_title, type PageListed } from './board_pages'
import { page_delete, page_delete_said, page_rename } from './board_pages_view'
import { Button } from './button'
import { ConfirmDelete } from './confirm_delete'
import { icon_delete, icon_rename } from './icons'
import { Fold } from './motion'
import { use_rail_drag, type Drag } from './rail_drag'
import { mark_words, RailMark, tally_sum, type Tally } from './rail_mark'
import type { Held } from './rail_place'
import { NameField, ProjectFold, ProjectNew } from './rail_projects'

// What a page's row shows besides its name.
export type PageMarks = {
  readonly tally: Tally
  readonly working: boolean
  readonly listening: boolean
}

// The board's folders now, from its document and its pages, as every device has them.
export function folders_now(editor: Editor, listed: readonly PageListed[]): FolderTree {
  const folders = folders_read(editor.getDocumentSettings().meta)
  const pages = listed.map((one) => editor.getPage(one.id as TLPageId)!)
  assert(pages.every((page) => page !== undefined), 'a page listed is a page of the board')
  return folders_tree(folders, pages)
}

// Changes to the folders are no change to the drawing that Undo takes back, as naming a page is.
function folders_write(editor: Editor, folders: readonly PageFolder[]): void {
  const meta = document_meta_with(editor.getDocumentSettings().meta, folders)
  editor.run(() => editor.updateDocumentSettings({ meta: meta as JsonObject }), {
    history: 'ignore',
  })
}

function filings_write(editor: Editor, filings: readonly PageFiling[]): void {
  editor.run(
    () => {
      for (const filing of filings) {
        const page = editor.getPage(filing.id as TLPageId)

        if (page !== undefined) {
          const meta = page_meta_filed(page.meta, filing) as JsonObject
          editor.updatePage({ id: page.id, meta })
        }
      }
    },
    { history: 'ignore' },
  )
}

function folder_id(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  const id = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  assert(id.length === 16, 'a folder id is sixteen hex digits')
  return id
}

// A new folder, last of the folders; null when the board holds as many as it may.
export function folder_create(editor: Editor, name: string): string | null {
  const clean = page_name_clean(name)
  assert(clean !== null, 'a folder is made with a name')
  const id = folder_id()
  const folders = folder_added(folders_read(editor.getDocumentSettings().meta), { id, name: clean })

  if (folders === null) return null

  folders_write(editor, folders)
  return id
}

// A folder deleted: its pages go to the top, after those already there, and none is deleted.
function folder_delete(editor: Editor, tree: FolderTree, id: string): void {
  const unfiled = folder_unfiled(tree, id)
  const pages = editor.getPages().length
  editor.run(() => {
    folders_write(editor, folder_removed(folders_read(editor.getDocumentSettings().meta), id))
    filings_write(editor, unfiled)
  })
  assert(editor.getPages().length === pages, 'deleting a folder deletes no page')
}

// A page just made, filed last in `folder`, or at the top.
export function page_file(editor: Editor, tree: FolderTree, page: string, folder: string | null) {
  const there = folder === null ? tree.loose : tree.folders.find((one) => one.id === folder)?.pages
  assert(there !== undefined, 'a page is filed in a folder of the board')
  // Those there are given their places as shown, so one never placed stays above the new one.
  const others = there.filter((id) => id !== page)
  const placed = others.map((id, place) => ({ id, folder, place }))
  filings_write(editor, [...placed, { id: page, folder, place: others.length }])
}

// The rail's filing of the tree, so the rail's own gestures move pages and folders: a folder is
// a project and a page a board, by an id a board could have, given in the board's order.
function filing_of(
  tree: FolderTree,
  listed: readonly PageListed[],
  keying: { readonly by_page: Map<string, string>; next: number },
) {
  const key_for = (id: string) => {
    const known = keying.by_page.get(id)
    if (known !== undefined) return known
    const made = keying.next.toString(16).padStart(16, '0')
    keying.next += 1
    keying.by_page.set(id, made)
    return made
  }
  const keys = new Map(listed.map((page) => [page.id, key_for(page.id)]))
  const pages = new Map(listed.map((page) => [keys.get(page.id)!, page.id]))
  const named = (id: string) => keys.get(id)!
  const filing: Filing = {
    projects: tree.folders.map((one) => ({
      id: one.id,
      name: one.name,
      created_at_ms: 0,
      boards: one.pages.map(named),
    })),
    loose: tree.loose.map(named),
  }
  assert(pages.size === listed.length, 'each page has a key of its own')
  return { filing, keys, pages }
}

// The tree a filing from the rail stands for.
function tree_of(filing: Filing, pages: ReadonlyMap<string, string>): FolderTree {
  const page = (key: string) => pages.get(key)!
  const tree = {
    folders: filing.projects.map((one) => ({
      id: one.id,
      name: one.name,
      pages: one.boards.map(page),
    })),
    loose: filing.loose.map(page),
  }
  assert(filing.projects.every((one) => one.parent === undefined), 'folders are one level deep')
  return tree
}

function filing_current(
  filing: Filing,
  current: Filing,
  pages: ReadonlyMap<string, string>,
): Filing {
  const seen = new Set<string>()
  const take = (ids: readonly string[]) =>
    ids.filter((id) => {
      if (!pages.has(id) || seen.has(id)) return false
      seen.add(id)
      return true
    })
  const projects = filing.projects.flatMap((project) => {
    const here = current.projects.find((one) => one.id === project.id)
    return here === undefined ? [] : [{ ...here, boards: take(project.boards) }]
  })
  for (const project of current.projects) {
    if (!projects.some((one) => one.id === project.id)) {
      projects.push({ ...project, boards: take(project.boards) })
    }
  }
  const loose = take(filing.loose)
  const missing = [...current.projects.flatMap((one) => one.boards), ...current.loose]
  for (const id of missing) {
    if (!pages.has(id) || seen.has(id)) continue
    seen.add(id)
    const project = current.projects.find((one) => one.boards.includes(id))
    if (project === undefined) loose.push(id)
    else projects.find((one) => one.id === project.id)!.boards.push(id)
  }
  assert(seen.size === pages.size, 'every page is shown once')
  return { projects, loose }
}

// A move kept: the pages it put elsewhere, and the folders, if their order changed.
function tree_keep(editor: Editor, before: FolderTree, after: FolderTree): void {
  const order = (tree: FolderTree) => tree.folders.map((one) => one.id).join(' ')
  const changed = filings_changed(before, after)
  editor.run(() => {
    if (order(before) !== order(after)) folders_write(editor, after.folders)

    filings_write(editor, changed)
  })
}

type TreeProps = {
  editor: Editor
  tree: FolderTree
  listed: readonly PageListed[]
  current: string
  editable: boolean
  marks: (page: string) => PageMarks

  // Folders open on arriving: the page in front's, and an agent's chosen here.
  opening: readonly string[]

  // Whether a new folder's field stands at the foot of the folders, and its name or none.
  naming: boolean
  onNamed: (name: string | null) => void
  onTurn: (page: string) => void
  onNewPage: (folder: string | null) => void
}

export function PagesTree(props: TreeProps) {
  const { editor, tree, listed, editable } = props
  const keying = useRef({ by_page: new Map<string, string>(), next: 1 })
  const map = useMemo(() => filing_of(tree, listed, keying.current), [tree, listed, keying])
  const [folds, folds_set] = useState<Readonly<Record<string, boolean>>>({})
  const [menu, menu_set] = useState<Held | null>(null)
  const [nav, nav_set] = useState<HTMLElement | null>(null)
  const opened = (id: string) => {
    const pages = tree.folders.find((one) => one.id === id)?.pages ?? []
    return folds[id] ?? (pages.length === 0 || props.opening.includes(id))
  }
  const fold = (id: string, open: boolean) => folds_set((all) => ({ ...all, [id]: open }))
  const drag = use_rail_drag(editable ? nav : null, {
    filing: map.filing,
    reconcile: (shown) => filing_current(shown, map.filing, map.pages),
    stand: null,
    folded: (id) => !opened(id),
    unfold: (id) => fold(id, true),
    rise: () => {},
    place: (_held, _from, _to, next) =>
      tree_keep(
        editor,
        tree,
        tree_of(filing_current(next, map.filing, map.pages), map.pages),
      ),
    menu: menu_set,
    flat: true,
  })
  const shown =
    drag === null ? map.filing : filing_current(drag.filing, map.filing, map.pages)
  const parts = { props, map, drag, menu, menu_set, opened, fold }
  return (
    <nav
      className="rail__nav folders"
      ref={nav_set}
      aria-label="Pages"
      data-holding={drag !== null || undefined}
    >
      {shown.projects.map((project) => folder_section(parts, project))}
      {props.naming && (
        <div className="rail__naming">
          <NameField
            initial=""
            label="Folder name"
            placeholder="New folder"
            onDone={props.onNamed}
          />
        </div>
      )}
      <ul className="rail__list">{shown.loose.map((key) => page_row(parts, key))}</ul>
    </nav>
  )
}

type Parts = {
  props: TreeProps
  map: ReturnType<typeof filing_of>
  drag: Drag | null
  menu: Held | null
  menu_set: (held: Held | null) => void
  opened: (id: string) => boolean
  fold: (id: string, open: boolean) => void
}

const holds = (drag: Drag | null, kind: Held['kind'], id: string) =>
  drag?.held.kind === kind && drag.held.id === id

function folder_section(parts: Parts, project: Filing['projects'][number]): ReactNode {
  const { props, map, drag, menu, menu_set, opened, fold } = parts
  const pages = project.boards.map((key) => map.pages.get(key)!)
  const held = holds(drag, 'project', project.id)
  const open = !held && opened(project.id)
  const carried = project.boards.find((key) => holds(drag, 'board', key))
  const own: Held = { kind: 'project', id: project.id }
  const marks = pages.map(props.marks)
  return (
    <FolderSection
      key={project.id}
      folder={{ id: project.id, name: project.name }}
      open={open}
      count={pages.length}
      tally={tally_sum(marks.map((one) => one.tally))}
      working={marks.some((one) => one.working)}
      held={held}
      target={drag?.target === project.id}
      editable={props.editable}
      menu_open={menu?.kind === 'project' && menu.id === project.id}
      onMenuOpen={(shown) => menu_set(shown ? own : null)}
      onToggle={() => fold(project.id, !open)}
      onNewPage={() => props.onNewPage(project.id)}
      onRename={(name) => folders_write(props.editor, folder_renamed(
        folders_read(props.editor.getDocumentSettings().meta), project.id, name,
      ))}
      onDelete={() => folder_delete(props.editor, props.tree, project.id)}
      carried={!open && carried !== undefined ? page_row(parts, carried) : null}
    >
      {project.boards.map((key) => page_row(parts, key))}
    </FolderSection>
  )
}

function page_row(parts: Parts, key: string): ReactNode {
  const { props, map, drag, menu, menu_set } = parts
  const id = map.pages.get(key)!
  const page = props.listed.find((one) => one.id === id)!
  const own: Held = { kind: 'board', id: key }
  return (
    <PageRow
      key={key}
      row={key}
      page={page}
      here={id === props.current}
      marks={props.marks(id)}
      held={holds(drag, 'board', key)}
      editable={props.editable}
      menu_open={menu?.kind === 'board' && menu.id === key}
      onMenuOpen={(shown) => menu_set(shown ? own : null)}
      onTurn={() => props.onTurn(id)}
      editor={props.editor}
      many={props.listed.length > 1}
    />
  )
}

type FolderProps = {
  folder: PageFolder
  open: boolean
  count: number
  tally: Tally
  working: boolean
  held: boolean
  target: boolean
  editable: boolean
  menu_open: boolean
  onMenuOpen: (open: boolean) => void
  onToggle: () => void
  onNewPage: () => void
  onRename: (name: string) => void
  onDelete: () => void
  carried: ReactNode
  children: ReactNode
}

// A folder: its caret and name over its pages, as a project is over its boards.
function FolderSection(props: FolderProps) {
  const { folder, open, count, held, target, editable } = props
  const [editing, editing_set] = useState(false)
  const name = useRef<HTMLButtonElement>(null)
  const renamed = (named: string | null) => {
    editing_set(false)
    const clean = named === null ? null : page_name_clean(named)

    if (clean !== null && clean !== folder.name) props.onRename(clean)

    window.requestAnimationFrame(() => name.current?.focus({ preventScroll: true }))
  }
  const items = [
    { icon: icon_rename, label: 'Rename', run: () => editing_set(true) },
    { icon: icon_delete, label: 'Delete folder', run: null },
  ]
  return (
    <section
      className="rail__project folders__folder"
      aria-label={folder.name}
      data-held={held || undefined}
    >
      <div
        className="rail__project-head"
        data-project={folder.id}
        data-target={target || undefined}
      >
        <ProjectFold name={folder.name} open={open} onToggle={props.onToggle} />
        {editing ? (
          <NameField initial={folder.name} label="Folder name" onDone={renamed} />
        ) : (
          <FolderName {...props} name={name} />
        )}
        {open && editable && (
          <ProjectNew
            label={`New page in ${folder.name}`}
            creating={false}
            onCreate={props.onNewPage}
          />
        )}
        {editable && (
          <RowActions
            label={`Actions for folder ${folder.name}`}
            open={props.menu_open}
            onOpen={props.onMenuOpen}
            back={name}
            items={items}
            asking={{
              title: `Delete the folder “${folder.name}”?`,
              said: 'Its pages are kept, at the top.',
              action: 'Delete folder',
              run: props.onDelete,
            }}
          />
        )}
      </div>
      {props.carried}
      <Fold open={open}>
        {count === 0 && <p className="rail__problem folders__empty">No pages in it yet.</p>}
        <ul className="rail__list">{props.children}</ul>
      </Fold>
    </section>
  )
}

// The folder's name, which folds it; folded, it says how many pages it holds and what waits.
function FolderName(props: FolderProps & { name: RefObject<HTMLButtonElement> }) {
  const { folder, open, count, tally, working, editable } = props
  return (
    <button
      ref={props.name}
      type="button"
      className="rail__project-open folders__name"
      aria-expanded={open}
      aria-description={editable ? 'Hold for actions' : undefined}
      onClick={props.onToggle}
    >
      <span className="rail__project-name">{folder.name}</span>
      {!open && <RailMark tally={tally} working={working} />}
      {!open && <span className="rail__project-count">{pages_text(count)}</span>}
      {!open && <span className="visually-hidden">{mark_words({ tally, working })}</span>}
    </button>
  )
}

const pages_text = (count: number) => `${count} ${count === 1 ? 'page' : 'pages'}`

type RowProps = {
  editor: Editor
  row: string
  page: PageListed
  here: boolean
  marks: PageMarks
  held: boolean
  editable: boolean
  many: boolean
  menu_open: boolean
  onMenuOpen: (open: boolean) => void
  onTurn: () => void
}

// A page: its name, a dot while an agent is there, and its tally, as a board's row has them.
function PageRow(props: RowProps) {
  const { editor, row, page, here, marks, held, editable } = props
  const [editing, editing_set] = useState(false)
  const name = useRef<HTMLButtonElement>(null)
  const title = page_title(page)
  const renamed = (named: string | null) => {
    editing_set(false)

    if (named !== null) page_rename(editor, page, page_name_clean(named))

    window.requestAnimationFrame(() => name.current?.focus({ preventScroll: true }))
  }
  // A name taken away gives the page its number again.
  const unnamed = () => {
    page_rename(editor, page, null)
    renamed(null)
  }
  const items = [{ icon: icon_rename, label: 'Rename', run: () => editing_set(true) }]
  const deletes = props.many ? [{ icon: icon_delete, label: 'Delete page', run: null }] : []
  return (
    <li className="rail__item" data-active={here} data-board={row} data-held={held || undefined}>
      <div className="rail__row">
        {marks.listening && <span className="rail__listening" />}
        {editing ? (
          <NameField
            initial={page.name ?? ''}
            label="Page name"
            placeholder={title}
            onDone={renamed}
            onEmpty={unnamed}
          />
        ) : (
          <button
            ref={name}
            type="button"
            className="rail__link folders__page"
            aria-current={here ? 'page' : undefined}
            aria-description={editable ? 'Hold for actions' : undefined}
            onClick={props.onTurn}
          >
            <span className="rail__name">{title}</span>
            <RailMark tally={marks.tally} working={marks.working} />
            <span className="visually-hidden">{mark_words(marks)}</span>
          </button>
        )}
      </div>
      {editable && (
        <RowActions
          label={`Actions for ${title}`}
          open={props.menu_open}
          onOpen={props.onMenuOpen}
          back={name}
          items={[...items, ...deletes]}
          asking={page_asking(editor, page)}
        />
      )}
    </li>
  )
}

// What the board asks before a page is deleted, and the deleting, as the pages' box does it.
function page_asking(editor: Editor, page: PageListed): Asking {
  return {
    ...page_delete_said(page),
    action: 'Delete page',
    run: () => page_delete(editor, page.id as TLPageId),
  }
}

type Asking = { title: string; said: string; action: string; run: () => void }
type Item = { icon: ReactNode; label: string; run: (() => void) | null }

type ActionsProps = {
  label: string
  open: boolean
  onOpen: (open: boolean) => void
  back: RefObject<HTMLButtonElement>
  items: readonly Item[]

  // What the item with no deed of its own, Delete, asks first, and does once it is confirmed.
  asking: Asking
}

// A row's menu under it, opened by holding the row, as a board's is in the list of boards: a
// screen reader finds it at a button only it is given.
function RowActions({ label, open, onOpen, back, items, asking }: ActionsProps) {
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [ending, ending_set] = useState(false)
  use_menu_outside(open ? menu : null, button, () => onOpen(false))
  use_menu_focus(menu, open)
  return (
    <>
      <button
        type="button"
        className="visually-hidden"
        ref={button}
        tabIndex={-1}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => onOpen(!open)}
      />
      <Fold open={open} className="rail__menu-fold folders__menu">
        <div
          role="menu"
          className="rail__menu"
          aria-label={label}
          ref={menu}
          onClick={() => onOpen(false)}
          onKeyDown={(event) => menu_keys(event, () => {
            onOpen(false)
            back.current?.focus()
          })}
        >
          {items.map((item) => (
            <Button
              key={item.label}
              kind="row"
              role="menuitem"
              tabIndex={-1}
              onClick={item.run ?? (() => ending_set(true))}
            >
              {item.icon} {item.label}
            </Button>
          ))}
        </div>
      </Fold>
      {ending && (
        <ConfirmDelete
          title={asking.title}
          said={asking.said}
          action={asking.action}
          onConfirm={() => {
            ending_set(false)
            asking.run()
          }}
          onCancel={() => {
            ending_set(false)
            back.current?.focus()
          }}
        />
      )}
    </>
  )
}
