import { useRef, useState, type ReactNode, type RefObject } from 'react'
import { assert } from '../shared/assert'
import { projects_removed, type BoardProject } from '../shared/board_project'
import { board_name_clean } from '../shared/board_session'
import { board_name_length_max, type Role } from '../shared/constants'
import { menu_keys, use_menu_focus, use_menu_outside } from './board_actions'
import { project_delete, project_rename, projects_with, type SessionsState } from './board_sessions'
import { icon_delete, icon_fold, icon_plus, icon_rename } from './icons'
import { ConfirmDelete } from './confirm_delete'
import { mark_words, RailMark, type Tally } from './rail_mark'
import { Fold, open_into_view } from './motion'
import { use_name_finish } from './name_finish'
import { relist_within } from './rail_drag'
import { project_href } from './rail_stand'
import { Button } from './button'

type SectionProps = {
  role: Role
  project: BoardProject
  open: boolean

  count: number
  empty: boolean

  tally: Tally

  working: boolean

  held: boolean
  target: boolean
  carried: ReactNode
  sessions: SessionsState
  creating: boolean

  naming: boolean

  menu_open: boolean
  onMenuOpen(open: boolean): void
  onToggle(): void
  onStand(): void
  onCreate(): void
  onProblem(text: string | null): void
  children: ReactNode
}

export const not_renamed = (name: string) =>
  `Not renamed “${name}”: the computer did not answer.`

export function ProjectSection(props: SectionProps) {
  const { project, open, empty, sessions, creating, held, target, carried } = props
  const { onToggle, onCreate, onProblem, children } = props
  const [editing, editing_set] = useState(false)
  const link = useRef<HTMLAnchorElement>(null)

  const rename = async (name: string | null) => {
    editing_set(false)

    if (name === null || name === project.name) return

    const renamed = await project_rename(project.id, name)
    onProblem(renamed === null ? not_renamed(name) : null)

    if (renamed !== null) sessions.file((all) => projects_with(all, renamed))
  }

  return (
    <section className="rail__project" aria-label={project.name} data-held={held || undefined}>
      <div
        className="rail__project-head"
        data-project={project.id}
        data-target={target || undefined}
      >
        <ProjectFold name={project.name} open={open} onToggle={onToggle} />
        {editing ? (
          <NameField initial={project.name} label="Project name" onDone={(n) => void rename(n)} />
        ) : (
          <ProjectOpen {...props} link={link} />
        )}
        {open && (
          <ProjectNew
            label={`New board in ${project.name}`}
            creating={creating}
            onCreate={onCreate}
          />
        )}
        <ProjectActions
          project={project}
          sessions={sessions}
          open={props.menu_open}
          link={link}
          onOpen={props.onMenuOpen}
          onRename={() => editing_set(true)}
          onDeleted={() => {
            const gone = () => sessions.file((all) => projects_removed(all, project.id))
            relist_within(link.current, gone)
          }}
          onProblem={onProblem}
        />
      </div>
      {!open && carried}
      <Fold open={open}>
        <Fold open={empty && !props.naming}>
          <p className="rail__problem" data-glide={project.id}>
            No boards in this project yet.
          </p>
        </Fold>
        {children}
      </Fold>
    </section>
  )
}

type FoldProps = { name: string; open: boolean; onToggle(): void }

export function ProjectFold({ name, open, onToggle }: FoldProps) {
  const toggle = (caret: HTMLElement) => {
    const section = caret.closest<HTMLElement>('.rail__project')
    assert(section !== null, 'a caret is in its project')

    if (!open) open_into_view(section)

    onToggle()
  }

  return (
    <Button
      kind="icon"
      className="rail__project-fold"
      aria-label={`Fold ${name}`}
      aria-expanded={open}
      onClick={(event) => toggle(event.currentTarget)}
    >
      <span className="rail__project-caret">{icon_fold}</span>
    </Button>
  )
}

type NewProps = { label: string; creating: boolean; onCreate(): void }

export function ProjectNew({ label, creating, onCreate }: NewProps) {
  return (
    <Button
      kind="icon"
      className="rail__project-new"
      aria-label={label}
      title={label}
      disabled={creating}
      onClick={onCreate}
    >
      {icon_plus}
    </Button>
  )
}

function ProjectOpen(props: SectionProps & { link: RefObject<HTMLAnchorElement> }) {
  const { role, project, open, count, tally, working, onStand } = props
  return (
    <a
      ref={props.link}
      className="rail__project-open"
      href={project_href(role, project.id)}
      draggable={false}
      aria-description="Hold for actions"
      aria-keyshortcuts="Shift+F10"
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return

        event.preventDefault()
        onStand()
      }}
    >
      <span className="rail__project-name">{project.name}</span>
      {!open && <RailMark tally={tally} working={working} />}
      {!open && <span className="rail__project-count">{boards_text(count)}</span>}
      {!open && <span className="visually-hidden">{mark_words({ tally, working })}</span>}
    </a>
  )
}

function boards_text(count: number): string {
  return `${count} ${count === 1 ? 'board' : 'boards'}`
}

type ActionsProps = {
  project: BoardProject
  sessions: SessionsState
  open: boolean
  onOpen(open: boolean): void

  link: RefObject<HTMLAnchorElement>
  onRename(): void
  onDeleted(): void
  onProblem(text: string | null): void
}

function ProjectActions(props: ActionsProps) {
  const { project, sessions, open, onOpen, link, onRename, onDeleted, onProblem } = props
  const button = useRef<HTMLButtonElement>(null)
  const { ending, ending_set, remove } = use_project_delete(link, onDeleted, onProblem)
  const menu = useRef<HTMLDivElement>(null)
  const label = `Actions for project ${project.name}`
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
      <Fold open={open} className="rail__menu-fold">
        <div
          role="menu"
          className="rail__menu"
          aria-label={label}
          ref={menu}
          onClick={() => onOpen(false)}
          onKeyDown={(event) =>
            menu_keys(event, () => {
              onOpen(false)
              link.current?.focus()
            })
          }
        >
          <Button kind="row" role="menuitem" tabIndex={-1} onClick={onRename}>
            {icon_rename} Rename
          </Button>
          <Button kind="row" role="menuitem" tabIndex={-1} onClick={() => ending_set(project)}>
            {icon_delete} Delete project
          </Button>
        </div>
      </Fold>
      {ending !== null && (
        <ConfirmDelete
          title={`Delete the project “${ending.name}”?`}
          said={kept_text(project, sessions.projects)}
          action="Delete project"
          onConfirm={() => void remove(ending)}
          onCancel={() => {
            ending_set(null)
            link.current?.focus()
          }}
        />
      )}
    </>
  )
}

function use_project_delete(
  link: RefObject<HTMLAnchorElement>,
  onDeleted: () => void,
  onProblem: (text: string | null) => void,
) {
  const [ending, asked_set] = useState<BoardProject | null>(null)
  const [removing, removing_set] = useState(false)
  const ending_set = (project: BoardProject | null) => {
    if (!removing) asked_set(project)
  }
  const remove = async (project: BoardProject) => {
    if (removing) return

    asked_set(null)
    removing_set(true)
    const deleted = await project_delete(project)
    removing_set(false)
    onProblem(deleted ? null : 'Project not deleted. Check the list and try again.')

    if (deleted) onDeleted()
    else link.current?.focus()
  }
  return { ending, ending_set, remove }
}

function kept_text(project: BoardProject, projects: readonly BoardProject[]): string {
  const above = projects.find((one) => one.id === project.parent)

  if (above !== undefined) return `What it holds goes to ${above.name}.`

  const inner = projects.some((one) => one.parent === project.id)
  return inner ? 'Its boards are kept, in no project, and its projects go to the top.'
    : 'Its boards are kept, in no project.'
}

type NameProps = {
  initial: string
  label: string
  placeholder?: string

  onDone(name: string | null): void

  onEmpty?: () => void
}

export function NameField({ initial, label, placeholder, onDone, onEmpty }: NameProps) {
  const [draft, draft_set] = useState(initial)
  const finish = use_name_finish((save, entered) => {
    const name = save ? board_name_clean(draft, board_name_length_max) : null

    if (entered && name === null && draft.trim() === '' && onEmpty !== undefined) return onEmpty()

    onDone(name)
  })

  return (
    <form
      className="rail__rename-form"
      onSubmit={(event) => {
        event.preventDefault()
        finish(true, true)
      }}
    >
      <input
        className="rail__input"
        aria-label={label}
        value={draft}
        maxLength={board_name_length_max}
        autoFocus
        enterKeyHint="done"
        placeholder={placeholder}
        onChange={(event) => draft_set(event.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return

          event.stopPropagation()
          finish(false)
        }}
      />
    </form>
  )
}
