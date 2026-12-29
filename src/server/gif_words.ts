// How a GIF from Giphy was found, for the agent it is sent to: the words looked for, and what
// Giphy calls it. They come with the message, and wait here under the picture sent in the GIF's
// place. Nothing is written down: words lost to a restart leave the picture, which says itself
// what it is.

import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import { pictures_count_max } from '../shared/chat_crop'
import { board_sessions_count_max } from '../shared/constants'
import type { GifFrom } from '../shared/gif_giphy'
import { gif_words_clean, gifs_told_valid, type GifTold } from '../shared/gifs'
import { event_pictures, type BoardEvent } from '../shared/whiteboard'

const kept_max = 64

type LooseWord = { readonly seq: number; readonly from: GifFrom }

export class GifWords {
  // By the board, then by the sha256 of the picture, the newest last.
  private readonly kept = new Map<string, Map<string, GifFrom>>()
  private readonly loose = new Map<string, LooseWord[]>()
  private readonly claimed = new Map<string, Map<string, number>>()
  private readonly latest = new Map<string, string>()
  private seq = 0

  keep(sha256: string, from: GifFrom, session?: string): void {
    assert(/^[0-9a-f]{64}$/.test(sha256), 'a picture taken has its sha256')
    assert(session === undefined || board_id_pattern.test(session), 'words belong to a board')
    const words = {
      searched: gif_words_clean(from.searched, 'searched'),
      title: gif_words_clean(from.title, 'title'),
    }
    if (session === undefined) return this.keep_loose(sha256, words)
    const board = this.kept.get(session) ?? new Map<string, GifFrom>()
    this.kept.delete(session)
    this.kept.set(session, board)
    board.delete(sha256)
    board.set(sha256, words)
    for (const old of [...board.keys()].slice(0, -kept_max)) board.delete(old)
    for (const old of [...this.kept.keys()].slice(0, -board_sessions_count_max)) {
      this.kept.delete(old)
    }
    assert(board.size <= kept_max, 'only the newest are kept')
    assert(this.kept.size <= board_sessions_count_max, 'only the newest boards are kept')
  }

  private keep_loose(sha256: string, from: GifFrom): void {
    const versions = this.loose.get(sha256) ?? []
    const seq = this.seq
    this.seq += 1
    this.loose.delete(sha256)
    this.loose.set(sha256, versions)
    versions.push({ seq, from })
    const trimmed = versions.splice(0, Math.max(0, versions.length - board_sessions_count_max))
    for (const old of trimmed) this.claimed_delete(sha256, old.seq)
    const latest = this.latest.get(sha256)
    const claims = latest === undefined ? undefined : this.claimed.get(latest)
    if (claims?.has(sha256)) {
      claims.delete(sha256)
      claims.set(sha256, seq)
    }
    for (const old of [...this.loose.keys()].slice(0, -kept_max)) {
      this.loose.delete(old)
      this.latest.delete(old)
      this.claimed_delete(old)
    }
    assert(
      versions.length > 0 && versions.length <= board_sessions_count_max,
      'versions are bounded',
    )
    assert(this.loose.size <= kept_max, 'only the newest pictures keep loose words')
    assert(Number.isSafeInteger(this.seq), 'sequence numbers stay exact')
  }

  forget(session: string): void {
    assert(session.length > 0, 'a board forgotten is named')
    this.kept.delete(session)
    this.claimed.delete(session)
    assert(this.kept.size <= board_sessions_count_max, 'forgotten boards leave no words')
  }

  private claimed_delete(sha256: string, seq?: number): void {
    for (const [session, claims] of [...this.claimed]) {
      if (seq !== undefined && claims.get(sha256) !== seq) continue
      claims.delete(sha256)
      if (claims.size === 0) this.claimed.delete(session)
    }
    assert([...this.claimed.values()].every((claims) => claims.size > 0), 'no empty claims remain')
    assert(this.claimed.size <= board_sessions_count_max, 'only the newest boards claim words')
  }

  private loose_told(session: string, sha256: string): GifFrom | undefined {
    const versions = this.loose.get(sha256)
    if (versions === undefined) return undefined
    const claims = this.claimed.get(session)
    const claimed = claims?.get(sha256)
    const mine = versions.find((one) => one.seq === claimed)
    if (mine !== undefined) return mine.from
    const taken = new Set<number>()
    for (const other of this.claimed.values()) {
      const seq = other.get(sha256)
      if (seq !== undefined) taken.add(seq)
    }
    let free: LooseWord | undefined
    for (let at = versions.length - 1; at >= 0 && free === undefined; at--) {
      if (!taken.has(versions[at]!.seq)) free = versions[at]
    }
    if (free === undefined) return undefined
    const next = claims ?? new Map<string, number>()
    this.claimed.delete(session)
    this.claimed.set(session, next)
    next.delete(sha256)
    next.set(sha256, free.seq)
    for (const old of [...next.keys()].slice(0, -kept_max)) next.delete(old)
    for (const old of [...this.claimed.keys()].slice(0, -board_sessions_count_max)) {
      this.claimed.delete(old)
    }
    this.latest.set(sha256, session)
    assert(next.size <= kept_max, 'one board claims only the newest pictures')
    assert(this.claimed.size <= board_sessions_count_max, 'claims are bounded by boards')
    return free.from
  }

  // What is known of the GIFs a request carries, or undefined when nothing is.
  told(event: Pick<BoardEvent, 'crop' | 'crops'>): readonly GifTold[] | undefined {
    const pictures = event_pictures(event)
    const session = pictures[0]?.session
    assert(pictures.every((picture) => picture.session === session), 'pictures share one board')
    const told = pictures.flatMap(({ sha256 }, index) => {
      const kept = session === undefined ? undefined : this.kept.get(session)?.get(sha256)
      const { searched, title } =
        (kept ?? (session === undefined ? undefined : this.loose_told(session, sha256))) ?? {}
      if (!searched && !title) return []

      return [{ picture: index + 1, ...(searched && { searched }), ...(title && { title }) }]
    })
    assert(told.length <= pictures_count_max, 'a picture is told of once')
    assert(told.length === 0 || gifs_told_valid(told), 'a host is told only what it can read')
    return told.length === 0 ? undefined : told
  }
}

export const gif_words = new GifWords()
