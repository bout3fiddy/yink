import { chat_view_key } from './agent_open'
import { useCallback, useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Role } from '../shared/constants'
import { mark_get, mark_set } from './device_marks'
import { follow_hub } from './follow_client'
import { icon_chat, icon_chat_down } from './icons'
import { ChatSize, use_chat_width } from './chat_resize'
import { SheetEdge, sheet_query, type SheetRest } from './chat_sheet'
import { use_presence } from './motion'
import { use_media } from './use_media'

export const chat_drawer_id = 'board-chat'

const kept_listeners = new Set<(role: Role, open: boolean) => void>()

export function use_chat_open(role: Role, session?: string): [boolean, (open: boolean) => void] {
  const key = chat_view_key(role)
  const [open, open_set] = useState(() => chat_stored(key))
  const choose = useCallback(
    (next: boolean) => {
      open_set(next)
      chat_store(key, next)
      if (session !== undefined) follow_hub.push_place({ board: session, chat_open: next })
    },
    [key, session],
  )
  useEffect(() => {
    const on_kept = (kept_role: Role, next: boolean) => {
      if (kept_role === role) open_set(next)
    }
    kept_listeners.add(on_kept)
    const stop_follow = follow_hub.on_place((place) => {
      if (session !== undefined && place.board !== null && place.board !== session) return
      open_set(place.chat_open)
      chat_store(key, place.chat_open)
    })
    return () => {
      kept_listeners.delete(on_kept)
      stop_follow()
    }
  }, [key, role, session])
  return [open, choose]
}

export function chat_open_stored(role: Role): boolean {
  return chat_stored(chat_view_key(role))
}

export function chat_open_keep(role: Role, open: boolean): void {
  chat_store(chat_view_key(role), open)
  for (const listener of kept_listeners) listener(role, open)
}

function chat_stored(key: string): boolean {
  const stored = mark_get(key)

  if (stored === 'chat') return true

  if (stored !== null && stored !== 'sketch') chat_store(key, false)

  return false
}

function chat_store(key: string, open: boolean): void {
  mark_set(key, open ? 'chat' : 'sketch')
}

type ButtonProps = {
  open: boolean
  unread: number

  present: boolean | null
  sleeping?: boolean
  onToggle: () => void
}

export function ChatButton({ open, unread, present, sleeping, onToggle }: ButtonProps) {
  return (
    <div className="chat-toggle">
      <button
        type="button"
        className="chat-toggle__button"
        aria-expanded={open}
        aria-controls={chat_drawer_id}
        onClick={onToggle}
      >
        <span className="chat-toggle__icon">
          {icon_chat}
          {present !== null && (
            <span
              className="chat-toggle__presence"
              data-testid="chat-presence"
              data-present={present}
              data-sleeping={sleeping || undefined}
              aria-hidden="true"
            />
          )}
        </span>
        <span className="chat-toggle__down" aria-hidden="true">
          {icon_chat_down}
        </span>
        <span className="chat-toggle__label">Chat</span>
        {present !== null && (
          <span className="visually-hidden">
            , {sleeping ? 'agent sleeping' : present ? 'agent connected' : 'no agent connected'}
          </span>
        )}
        {unread > 0 && (
          <>
            <span className="chat-toggle__unread" data-testid="chat-unread" aria-hidden="true">
              {unread > 9 ? '9+' : unread}
            </span>
            <span className="visually-hidden">
              , {unread} new {unread === 1 ? 'answer' : 'answers'}
            </span>
          </>
        )}
      </button>
    </div>
  )
}

type DrawerProps = {
  role: Role
  open: boolean
  onClose: () => void
  children?: ReactNode

  slot?: (drawer: HTMLElement | null) => void

  half?: boolean
}

export const drawer_keys = (close: () => void) => (event: KeyboardEvent<HTMLElement>) => {
  if (event.key !== 'Escape') return

  event.preventDefault()
  close()
}

export function ChatDrawer({ role, open, onClose, children, slot, half = false }: DrawerProps) {
  const width = use_chat_width(role)
  const presence = use_presence<HTMLElement>(open)
  const sheet = use_media(sheet_query)
  const opens: SheetRest = half ? 'half' : 'full'
  const [rest, rest_set] = useState<SheetRest>(opens)
  const { ref } = presence
  const drawn = useCallback(
    (node: HTMLElement | null) => {
      ref.current = node
      slot?.(node)
    },
    [ref, slot],
  )

  if (!presence.mounted && rest !== opens) rest_set(opens)

  if (!presence.mounted) return null

  return (
    <aside
      ref={drawn}
      id={chat_drawer_id}
      className="drawer"
      aria-label="Chat"
      onKeyDown={drawer_keys(onClose)}
      {...presence.props}
    >
      {children}
      {sheet ? (
        <SheetEdge rest={rest} rest_set={rest_set} controls={chat_drawer_id} close={onClose} />
      ) : (
        <ChatSize {...width} controls={chat_drawer_id} close={onClose} />
      )}
    </aside>
  )
}
