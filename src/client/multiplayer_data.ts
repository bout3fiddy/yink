// Client-side data hooks and fetch helpers for board-scoped multiplayer.
// Polls only while the multiplayer flag is on and the page is visible.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { use_visit } from './visit'
import { page_write, reply_unused } from './page_generation'
import { poll_fetch } from './poll_fetch'
import { board_poll } from './held_fetch'
import { signal_within } from './signal_within'
import { request_id } from './chat_delivery'
import {
  path_multiplayer,
  type GuestDraftView,
  type GuestListed,
  type KnockListed,
  type PeopleMessage,
} from '../shared/multiplayer'

export type MeState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'none' }
  | { readonly kind: 'revoked' }
  | { readonly kind: 'owner'; readonly owner_name: string }
  | {
      readonly kind: 'guest'
      readonly guest: { readonly id: string; readonly board: string; readonly name: string }
      readonly board_name: string
      readonly owner_name: string
    }

export type InviteInfo = {
  readonly code: string
  readonly url: string
  readonly expires_ms: number
}

export type BoardMultiplayerState = {
  readonly owner_name: string
  readonly board_name: string
  readonly messages: readonly PeopleMessage[]
  readonly drafts: readonly GuestDraftView[]
  readonly guests: readonly GuestListed[]
  readonly knocks: readonly KnockListed[]
  readonly guest_shapes_count: number
  readonly revoked: boolean
}

type PostResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; retryable: boolean }

const empty_state: BoardMultiplayerState = {
  owner_name: '',
  board_name: '',
  messages: [],
  drafts: [],
  guests: [],
  knocks: [],
  guest_shapes_count: 0,
  revoked: false,
}

async function json_post<T>(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<PostResult<T>> {
  try {
    const res = await page_write(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
    const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!res.ok) {
      const msg = typeof payload?.message === 'string' ? payload.message : 'Request failed.'
      const retryable = res.status === 408 || res.status === 429 || res.status >= 500
      return { ok: false, error: msg, retryable }
    }
    if (payload === null) return { ok: false, error: 'Incomplete answer.', retryable: true }
    return { ok: true, data: payload as T }
  } catch {
    return { ok: false, error: 'Could not reach the computer.', retryable: true }
  }
}

export function multiplayer_me(gone: AbortSignal, board: string | null = null) {
  // A paired page may still be opening its direct line. Only a plain HTTP page
  // needs to give this background slot back to other readers on a deadline.
  const signal = location.protocol === 'http:' ? signal_within(15_000, gone) : gone
  const query = board === null ? '' : `?session=${board}`
  return poll_fetch(`${path_multiplayer}/me${query}`, { cache: 'no-store', signal })
}

export function use_multiplayer_me(enabled: boolean, board: string | null = null): MeState {
  const [state, set_state] = useState<MeState | null>(null)

  useEffect(() => {
    if (!enabled) {
      set_state(null)
      return
    }
    const gone = new AbortController()
    const finish = (next: MeState) => {
      if (gone.signal.aborted) return
      set_state(next)
    }
    const load = async () => {
      try {
        const res = await multiplayer_me(gone.signal, board)
        if (res.status === 401) return finish({ kind: 'revoked' })
        if (res.status === 403) {
          const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
          return finish({ kind: data?.code === 'guest_forbidden' ? 'revoked' : 'none' })
        }
        if (!res.ok) return finish({ kind: 'none' })
        const data = (await res.json()) as Record<string, unknown>
        if (data.role === 'guest' && data.guest) {
          return finish({
            kind: 'guest',
            guest: data.guest as { id: string; board: string; name: string },
            board_name: String(data.board_name ?? 'Board'),
            owner_name: String(data.owner_name ?? 'Host'),
          })
        }
        finish({ kind: 'owner', owner_name: String(data.owner_name ?? '') })
      } catch {
        finish({ kind: 'none' })
      }
    }
    void load()
    return () => gone.abort()
  }, [enabled, board])

  return state ?? (enabled ? { kind: 'loading' } : { kind: 'none' })
}

const profile_poll_ms = 5000

export function use_profile_name(enabled: boolean) {
  const [name, set_name] = useState<string>('')
  const [loaded, set_loaded] = useState(false)

  use_visit((gone) => {
    if (!enabled) return
    let phase: 'idle' | 'reading' | 'closed' = 'idle'
    const closed = () => phase === 'closed'
    const read = async () => {
      if (phase !== 'idle') return
      phase = 'reading'
      let next: string | null = null
      try {
        const res = await fetch(`${path_multiplayer}/name`, {
          cache: 'no-store',
          signal: signal_within(15_000, gone),
        })
        if (!res.ok) reply_unused(res)
        else {
          const data = (await res.json().catch(() => null)) as { name?: unknown } | null
          if (data !== null && typeof data.name === 'string') next = data.name
        }
      } catch {}
      if (closed()) return
      phase = 'idle'
      if (next !== null) set_name(next)
      set_loaded(true)
    }
    void read()
    const timer = window.setInterval(() => void read(), profile_poll_ms)
    return () => {
      phase = 'closed'
      window.clearInterval(timer)
    }
  }, [enabled])

  const save = useCallback(async (next: string): Promise<string | null> => {
    const out = await json_post<{ name: string }>(`${path_multiplayer}/name`, { name: next })
    if (!out.ok) return out.error
    return null
  }, [])

  return { name, loaded, save }
}

export function multiplayer_chat(session: string, gone: AbortSignal) {
  return board_poll(`${path_multiplayer}/chat?session=${session}`, {
    cache: 'no-store', signal: signal_within(5000, gone),
  })
}

type Visit =
  | { phase: 'absent' | 'polling' | 'paused' | 'ended' }
  | { phase: 'snapshot'; gone: AbortController }

function use_mp_poll(session: string, enabled: boolean) {
  const [state, set_state] = useState<BoardMultiplayerState>(empty_state)
  // An action may finish after the person has left. Its refresh belongs to this
  // visit only, even when the same board is opened again.
  const visit = useMemo<{ current: Visit }>(
    () => ({ current: { phase: 'absent' } }),
    [session, enabled],
  )
  const refresh = useCallback(async () => {
    const { current } = visit
    if (current.phase === 'absent' || current.phase === 'ended') return
    if (current.phase === 'snapshot') current.gone.abort()

    const gone = new AbortController()
    const snapshot: Visit = { phase: 'snapshot', gone }
    visit.current = snapshot
    try {
      const res = await multiplayer_chat(session, gone.signal)
      if (!res.ok || gone.signal.aborted) reply_unused(res)
      if (gone.signal.aborted) return
      if (res.status === 401 || res.status === 403) {
        return set_state((prev) => ({ ...prev, revoked: true }))
      }
      if (!res.ok) return
      const data = (await res.json()) as Partial<BoardMultiplayerState>
      if (gone.signal.aborted) return
      set_state({
        owner_name: data.owner_name ?? 'Host',
        board_name: data.board_name ?? '',
        messages: data.messages ?? [],
        drafts: data.drafts ?? [],
        guests: data.guests ?? [],
        knocks: data.knocks ?? [],
        guest_shapes_count: data.guest_shapes_count ?? 0,
        revoked: false,
      })
    } catch {
      // Quiet retry on next poll tick.
    } finally {
      if (visit.current === snapshot) visit.current = { phase: 'polling' }
    }
  }, [session, visit])

  useEffect(() => {
    if (!enabled) return
    visit.current = { phase: 'polling' }
    void refresh()
    const timer = window.setInterval(() => {
      if (visit.current.phase === 'snapshot') return
      if (window.document.visibilityState === 'visible') void refresh()
      else visit.current = { phase: 'paused' }
    }, 1500)
    return () => {
      const { current } = visit
      visit.current = { phase: 'ended' }
      window.clearInterval(timer)
      if (current.phase === 'snapshot') current.gone.abort()
    }
  }, [enabled, refresh, visit])

  return { state, refresh }
}

function use_mp_draft_actions(session: string, refresh: () => Promise<void>) {
  const ask_key = useRef<{ mark: string; key: string } | null>(null)
  const post_people = useCallback(
    async (text: string): Promise<string | null> => {
      const out = await json_post(`${path_multiplayer}/chat?session=${session}`, { text })
      if (!out.ok) return out.error
      void refresh()
      return null
    },
    [session, refresh],
  )
  const submit_draft = useCallback(
    async (text: string, shape_ids: readonly string[], agent: string | null) => {
      const mark = JSON.stringify([text, shape_ids, agent])
      const sent = ask_key.current?.mark === mark ? ask_key.current : { mark, key: request_id() }
      ask_key.current = sent
      const body = { text, shape_ids, request_id: sent.key, ...(agent ? { agent } : {}) }
      const out = await json_post(`${path_multiplayer}/draft?session=${session}`, body)
      if (!out.ok) return out.error
      ask_key.current = null
      void refresh()
      return null
    },
    [session, refresh],
  )
  const cancel_draft = useCallback(
    async (draft_id: string) => {
      ask_key.current = null
      await json_post(`${path_multiplayer}/draft/cancel?session=${session}`, { draft_id })
      void refresh()
    },
    [session, refresh],
  )
  const decide_draft = useCallback(
    async (
      draft_id: string,
      bundle_hash: string,
      action: 'accept' | 'dismiss',
      edited_text?: string,
    ): Promise<string | null> => {
      const payload = {
        draft_id,
        bundle_hash,
        action,
        ...(edited_text !== undefined ? { edited_text } : {}),
      }
      const out = await json_post(`${path_multiplayer}/draft/decide?session=${session}`, payload)
      if (!out.ok) return out.error
      void refresh()
      return null
    },
    [session, refresh],
  )
  return { post_people, submit_draft, cancel_draft, decide_draft }
}

// A reissue leaves the current code visible until a replacement is ready.
// Only the latest request may install a code, and ending the room retires it.
type Invitation =
  | { phase: 'empty'; code: null }
  | { phase: 'issuing'; code: InviteInfo | null; request: symbol }
  | { phase: 'live'; code: InviteInfo }
  | { phase: 'failed'; code: InviteInfo | null }

export function use_board_multiplayer(session: string, enabled: boolean) {
  const { state, refresh } = use_mp_poll(session, enabled)
  const [invitation, set_invitation] = useState<Invitation & { error: string | null }>({
    phase: 'empty', code: null, error: null,
  })
  const draft_actions = use_mp_draft_actions(session, refresh)

  const run_room = useCallback(
    async (path: string, body: unknown): Promise<boolean> => {
      set_invitation((prior) => ({ ...prior, error: null }))
      const out = await json_post(path, body)
      if (!out.ok) set_invitation((prior) => ({ ...prior, error: out.error }))
      void refresh()
      return out.ok
    },
    [refresh],
  )

  const invite_create = useCallback(async () => {
    const request = Symbol()
    set_invitation(({ code }) => ({ phase: 'issuing', request, code, error: null }))
    const out = await json_post<InviteInfo>(`${path_multiplayer}/invite?session=${session}`, {})
    set_invitation((prior) => {
      if (prior.phase !== 'issuing' || prior.request !== request) return prior
      return out.ok
        ? { phase: 'live', code: out.data, error: prior.error }
        : { phase: 'failed', code: prior.code, error: out.error }
    })
    if (out.ok) void refresh()
  }, [session, refresh])

  const admit = useCallback(
    (knock_id: string) => run_room(`${path_multiplayer}/admit?session=${session}`, { knock_id }),
    [session, run_room],
  )
  const deny = useCallback(
    (knock_id: string) => run_room(`${path_multiplayer}/deny?session=${session}`, { knock_id }),
    [session, run_room],
  )
  const kick = useCallback(
    (guest_id: string) => run_room(`${path_multiplayer}/kick?session=${session}`, { guest_id }),
    [session, run_room],
  )
  const end_room = useCallback(async () => {
    const ended = await run_room(`${path_multiplayer}/kick?session=${session}`, { all: true })
    if (!ended) return
    set_invitation(({ error }) => ({ phase: 'empty', code: null, error }))
  }, [session, run_room])

  return {
    state,
    invite: invitation.code,
    error: invitation.error,
    refresh,
    invite_create,
    admit,
    deny,
    kick,
    end_room,
    ...draft_actions,
  }
}

type InviteFound = { board: string; board_name: string; owner_name: string }

export type InviteInfoResult =
  | { ok: true; data: InviteFound }
  | { ok: false; retryable: boolean }

export async function invite_info_fetch(
  code: string,
  gone?: AbortSignal,
): Promise<InviteInfoResult> {
  const signal = gone === undefined ? undefined : signal_within(15_000, gone)
  try {
    const res = await fetch(`${path_multiplayer}/invite-info?code=${encodeURIComponent(code)}`, {
      cache: 'no-store',
      signal,
    })
    if (!res.ok) return { ok: false, retryable: res.status !== 404 }
    const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (payload === null) return { ok: false, retryable: true }
    return { ok: true, data: payload as InviteFound }
  } catch {
    return { ok: false, retryable: true }
  }
}

export async function guest_knock_send(code: string, name: string) {
  return json_post<{ id: string; secret: string; board: string; name: string }>(
    `${path_multiplayer}/knock`,
    { code, name },
  )
}

type KnockAnswer = {
  state: 'waiting' | 'denied' | 'admitted'
  board_url?: string
  board_name?: string
  owner_name?: string
}

export async function guest_knock_poll(id: string, secret: string, gone?: AbortSignal) {
  const signal = gone === undefined ? undefined : signal_within(5000, gone)
  return json_post<KnockAnswer>(`${path_multiplayer}/knock/poll`, { id, secret }, signal)
}
