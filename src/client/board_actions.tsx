import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { board_label, type BoardSession } from '../shared/board_session'
import type { BoardMenuItem } from './board_menu'
import { session_delete } from './board_sessions'
import { icon_delete, icon_prompt, icon_rename } from './icons'
import { BoardPrompt } from './board_prompt'
import { ConfirmDelete } from './confirm_delete'
import { Fold, open_into_view } from './motion'
import { Button } from './button'

type Props = {
  session: BoardSession
  project?: string | null

  extra: readonly BoardMenuItem[]

  open: boolean
  onOpen(open: boolean): void

  link: RefObject<HTMLAnchorElement>
  onRename(): void
  onRemove(id: string): void
  onError(): void
  onExtra(): void

  children: ReactNode
}

const sheets = {
  prompt: BoardPrompt,
}

export function BoardActions(props: Props) {
  const { session, extra, open, onOpen, link, onRename, onRemove, onError, onExtra } = props
  const project = props.project ?? null
  const [asking, asking_set] = useState<'prompt' | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const { busy, ending, ending_set, remove } = use_board_delete(link, project, onRemove, onError)
  const Sheet = asking === null ? undefined : sheets[asking]
  use_menu_focus(menu, open)

  const dismiss = () => {
    onOpen(false)
    link.current?.focus()
  }
  const settle = () => {
    asking_set(null)
    ending_set(null)
    link.current?.focus()
  }
  const pick = (action: MenuAction) => {
    onOpen(false)

    if (action === 'rename') onRename()
    else if (action === 'delete') ending_set(session)
    else asking_set(action)
  }

  return (
    <>
      <div className="rail__row">
        {props.children}
        <button
          type="button"
          className="visually-hidden"
          ref={button}
          tabIndex={-1}
          aria-label={`Actions for ${board_label(session)}`}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={busy}
          onClick={() => onOpen(!open)}
        />
      </div>
      <Fold open={open} className="rail__menu-fold">
        <ActionMenu
          session={session}
          extra={extra}
          menu={menu}
          trigger={button}
          onOutside={() => onOpen(false)}
          onDismiss={dismiss}
          onPick={pick}
          onExtra={(item) => {
            onOpen(false)
            onExtra()
            extra_run(menu, link, item)
          }}
        />
      </Fold>
      {ending !== null && (
        <ConfirmDelete
          {...board_delete_said(ending.session)}
          onConfirm={() => void remove(ending)}
          onCancel={settle}
        />
      )}
      {Sheet !== undefined && <Sheet session={session} onClose={settle} />}
    </>
  )
}

function extra_run(
  menu: RefObject<HTMLDivElement>,
  link: RefObject<HTMLAnchorElement>,
  item: BoardMenuItem,
): void {
  item.run()
  const focused = document.activeElement

  if (focused === null || focused === document.body || menu.current?.contains(focused))
    link.current?.focus({ preventScroll: true })
}

const board_delete_said = (session: BoardSession) => ({
  title: `Delete “${board_label(session)}”?`,
  said: 'This deletes the board and its contents. It cannot be undone.',
  action: 'Delete board',
})

type BoardEnding = { session: BoardSession; project: string | null }

function use_board_delete(
  link: RefObject<HTMLAnchorElement>,
  project: string | null,
  onRemove: (id: string) => void,
  onError: () => void,
) {
  const [busy, busy_set] = useState(false)
  const [ending, ending_set] = useState<BoardEnding | null>(null)
  const ask = (session: BoardSession | null) =>
    ending_set(session === null ? null : { session, project })
  const remove = async (selected: BoardEnding) => {
    const rail = link.current?.closest('aside')
    ending_set(null)
    busy_set(true)
    const removed = await session_delete(selected.session, selected.project)
    busy_set(false)

    if (removed) onRemove(selected.session.id)
    else onError()

    restore_focus(rail, removed ? null : link.current)
  }
  return { busy, ending, ending_set: ask, remove }
}

function restore_focus(rail: HTMLElement | null | undefined, row: HTMLAnchorElement | null) {
  window.requestAnimationFrame(() => {
    if (document.activeElement !== document.body) return

    const next = row ?? rail?.querySelector<HTMLAnchorElement>('[aria-current="page"]')
    const target = next ?? rail?.querySelector<HTMLButtonElement>('.rail__new')
    target?.focus()
  })
}

type MenuAction = 'rename' | 'prompt' | 'delete'

type MenuProps = {
  session: BoardSession
  extra: readonly BoardMenuItem[]
  menu: RefObject<HTMLDivElement>
  trigger: RefObject<HTMLButtonElement>
  onOutside(): void
  onDismiss(): void
  onPick(action: MenuAction): void
  onExtra(item: BoardMenuItem): void
}

function ActionMenu(props: MenuProps) {
  const { session, extra, menu, trigger, onOutside, onDismiss, onPick, onExtra } = props
  use_menu_outside(menu, trigger, onOutside)

  return (
    <div
      role="menu"
      className="rail__menu"
      aria-label={`Actions for ${board_label(session)}`}
      ref={menu}
      onKeyDown={(event) => menu_keys(event, onDismiss)}
    >
      <Button kind="row" role="menuitem" tabIndex={-1} onClick={() => onPick('rename')}>
        {icon_rename} Rename
      </Button>
      <Button kind="row" role="menuitem" tabIndex={-1} onClick={() => onPick('prompt')}>
        {icon_prompt} Prompt
      </Button>
      {extra.map((item) => (
        <Button
          kind="row"
          key={item.label}
          role="menuitem"
          tabIndex={-1}
          disabled={item.disabled}
          onClick={() => onExtra(item)}
        >
          {item.icon} {item.label}
        </Button>
      ))}
      <Button kind="row" role="menuitem" tabIndex={-1} onClick={() => onPick('delete')}>
        {icon_delete} Delete
      </Button>
    </div>
  )
}

export function use_menu_focus(menu: RefObject<HTMLDivElement>, open: boolean): void {
  useEffect(() => {
    const element = menu.current

    if (!open || element === null) return

    open_into_view(element.closest<HTMLElement>('.fold') ?? element)
    element.querySelector('button')?.focus({ preventScroll: true })
  }, [menu, open])
}

export function use_menu_outside(
  menu: RefObject<HTMLDivElement> | null,
  trigger: RefObject<HTMLButtonElement>,
  onOutside: () => void,
): void {
  const close = useRef(onOutside)
  close.current = onOutside
  useEffect(() => {
    if (menu === null) return

    const outside = (event: Event) => {
      const target = event.target

      if (!(target instanceof Node) || menu.current?.contains(target)) return

      if (!trigger.current?.contains(target)) close.current()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
    }
  }, [menu, trigger])
}

export function menu_keys(event: KeyboardEvent<HTMLDivElement>, dismiss: () => void) {
  const key = event.key

  if (key === 'Escape' || key === 'Tab') {
    if (key === 'Escape') event.preventDefault()

    event.stopPropagation()
    return dismiss()
  }

  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return

  event.preventDefault()
  const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')
  const count = buttons.length
  const current = Array.prototype.indexOf.call(buttons, event.target) as number

  if (count === 0 || current < 0) return

  const step = key === 'ArrowUp' ? -1 : 1
  const next = key === 'Home' ? 0 : key === 'End' ? count - 1 : (current + count + step) % count
  buttons[next]!.focus()
}
